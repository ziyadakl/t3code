import type { CDPSession } from "playwright-core";

import { CANCEL_ELEMENT_PICK_SCRIPT, ELEMENT_PICK_SCRIPT } from "./elementPickScript.ts";
import {
  PAGE_REACT_INSPECTOR,
  type PageReactContext,
  type PageReactSource,
} from "./pageReactInspectorScript.ts";

// Element picking for streamed tabs. A viewer asks for one pick at a time; the script waits
// in the page for a click and answers with the element, or null on Escape, cancel or navigation.
const ELEMENT_PICK_WORLD = "t3-element-pick";

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface ElementPick {
  readonly pageUrl: string;
  readonly pageTitle: string | null;
  readonly tagName: string;
  readonly label: string;
  /** The element-selector trail, such as `main > section.pricing > div.card`. */
  readonly location: string;
  readonly text: string;
  /** Trimmed and pretty-printed; deep subtrees become `<!-- N more children -->`. */
  readonly html: string;
  /** Page CSS px, relative to the viewport the pick was made in. */
  readonly rect: Box;
  readonly viewport: { readonly width: number; readonly height: number };
  /** A CSS selector only this element matches in the page. */
  readonly selector: string | null;
  readonly theme: "light" | "dark" | null;
  /** React component names from the element up; empty outside a React development build. */
  readonly components: ReadonlyArray<string>;
  /** Where the nearest component renders the element, when the build maps its sources. */
  readonly source: PageReactSource | null;
}

export interface ElementPickOutput {
  readonly _tag: "elementPick";
  readonly id: string;
  readonly pick: ElementPick | null;
}

interface ArmedPick {
  readonly session: CDPSession;
  contextId: number | null;
  cancelled: boolean;
}

const armedPicks = new WeakMap<object, ArmedPick>();

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const asTheme = (value: unknown): ElementPick["theme"] =>
  value === "light" || value === "dark" ? value : null;

const NO_REACT_CONTEXT: PageReactContext = { components: [], source: null };

/** Page-world answers are page-controlled, so anything malformed reads as no React context. */
const asReactContext = (value: unknown): PageReactContext => {
  if (typeof value !== "object" || value === null) return NO_REACT_CONTEXT;
  const { components, source } = value as Record<string, unknown>;
  const names = Array.isArray(components)
    ? components.filter((name): name is string => typeof name === "string").slice(0, 6)
    : [];
  if (typeof source !== "object" || source === null) return { components: names, source: null };
  const { file, line, column } = source as Record<string, unknown>;
  if (typeof file !== "string" || file === "" || !isFiniteNumber(line)) {
    return { components: names, source: null };
  }
  return {
    components: names,
    source: { file, line, column: isFiniteNumber(column) ? column : null },
  };
};

const asElementPick = (value: unknown): ElementPick | null => {
  if (typeof value !== "object" || value === null) return null;
  const {
    pageUrl,
    pageTitle,
    tagName,
    label,
    location,
    text,
    html,
    rect,
    viewport,
    selector,
    theme,
  } = value as Record<string, unknown>;
  const strings = [pageUrl, tagName, label, location, text, html];
  if (!strings.every((field) => typeof field === "string")) return null;
  if (pageTitle !== null && typeof pageTitle !== "string") return null;
  if (typeof rect !== "object" || rect === null) return null;
  if (typeof viewport !== "object" || viewport === null) return null;
  const { x, y, width, height } = rect as Record<string, unknown>;
  const view = viewport as Record<string, unknown>;
  if (![x, y, width, height, view.width, view.height].every(isFiniteNumber)) return null;
  return {
    pageUrl: pageUrl as string,
    pageTitle,
    tagName: tagName as string,
    label: label as string,
    location: location as string,
    text: text as string,
    html: html as string,
    rect: { x, y, width, height } as Box,
    viewport: { width: view.width as number, height: view.height as number },
    selector: typeof selector === "string" && selector !== "" ? selector : null,
    theme: asTheme(theme),
    components: [],
    source: null,
  };
};

/**
 * The isolated world cannot see React's fibers, so the picked node is resolved again in the
 * page's main world and inspected there. Any failure leaves the pick without React context.
 */
const inspectInMainWorld = async (
  session: CDPSession,
  contextId: number,
): Promise<PageReactContext> => {
  const { result } = await session.send("Runtime.evaluate", {
    contextId,
    expression:
      "(() => { const el = globalThis.__t3PickedElement; globalThis.__t3PickedElement = undefined; return el; })()",
  });
  if (!result.objectId) return NO_REACT_CONTEXT;
  const { node } = await session.send("DOM.describeNode", { objectId: result.objectId });
  await session.send("Runtime.releaseObject", { objectId: result.objectId });
  const { object } = await session.send("DOM.resolveNode", { backendNodeId: node.backendNodeId });
  if (!object.objectId) return NO_REACT_CONTEXT;
  try {
    const inspected = await session.send("Runtime.callFunctionOn", {
      objectId: object.objectId,
      functionDeclaration: `function () { return (${PAGE_REACT_INSPECTOR})(this); }`,
      awaitPromise: true,
      returnByValue: true,
    });
    return asReactContext(inspected.exceptionDetails ? null : inspected.result.value);
  } finally {
    await session
      .send("Runtime.releaseObject", { objectId: object.objectId })
      .catch(() => undefined);
  }
};

/** Arms the picker for `owner` (one viewer) and pushes its single answer. */
export const startElementPick = async (
  owner: object,
  session: CDPSession,
  id: string,
  push: (output: ElementPickOutput) => void,
): Promise<void> => {
  const armed: ArmedPick = { session, contextId: null, cancelled: false };
  armedPicks.set(owner, armed);
  let pick: ElementPick | null = null;
  try {
    const { frameTree } = await session.send("Page.getFrameTree");
    const { executionContextId } = await session.send("Page.createIsolatedWorld", {
      frameId: frameTree.frame.id,
      worldName: ELEMENT_PICK_WORLD,
    });
    armed.contextId = executionContextId;
    if (!armed.cancelled) {
      const { result, exceptionDetails } = await session.send("Runtime.evaluate", {
        contextId: executionContextId,
        expression: ELEMENT_PICK_SCRIPT,
        awaitPromise: true,
        returnByValue: true,
      });
      pick = exceptionDetails === undefined ? asElementPick(result.value) : null;
      if (pick) {
        const react = await inspectInMainWorld(session, executionContextId).catch(
          () => NO_REACT_CONTEXT,
        );
        pick = { ...pick, ...react };
      }
    }
  } catch {
    // A navigation destroys the world mid-pick; the viewer hears null and leaves pick mode.
    pick = null;
  } finally {
    if (armedPicks.get(owner) === armed) armedPicks.delete(owner);
  }
  push({ _tag: "elementPick", id, pick });
};

/** Disarms `owner`'s picker, so a page it no longer controls takes clicks again. */
export const cancelElementPick = async (owner: object): Promise<void> => {
  const armed = armedPicks.get(owner);
  if (!armed) return;
  armedPicks.delete(owner);
  armed.cancelled = true;
  if (armed.contextId === null) return;
  await armed.session
    .send("Runtime.evaluate", {
      contextId: armed.contextId,
      expression: CANCEL_ELEMENT_PICK_SCRIPT,
    })
    .catch(() => undefined);
};
