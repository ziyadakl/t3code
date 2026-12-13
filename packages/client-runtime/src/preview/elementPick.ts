// Element picking on a streamed (server) tab: the viewer asks for one pick at a time by id,
// and the server answers that id with the picked element or null when pick mode ended.

export type PreviewElementPickInput =
  | { readonly type: "pickElement"; readonly id: string }
  | { readonly type: "cancelPick" };

export interface PreviewElementPick {
  readonly pageUrl: string;
  readonly pageTitle: string | null;
  readonly tagName: string;
  readonly label: string;
  /** The element-selector trail, such as `main > section.pricing > div.card`. */
  readonly location: string;
  /** A CSS selector only this element matches; null from a picker that sends none. */
  readonly selector: string | null;
  readonly text: string;
  /** Trimmed and pretty-printed; deep subtrees become `<!-- N more children -->`. */
  readonly html: string;
  /** Page CSS px within `viewport`. */
  readonly rect: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  readonly viewport: { readonly width: number; readonly height: number };
  /** The page's color scheme; null from a picker that sends none. */
  readonly theme: "light" | "dark" | null;
  /** React component names from the element up; empty outside a React development build. */
  readonly components: ReadonlyArray<string>;
  /** Where the nearest component renders the element, as the page's source map names it. */
  readonly source: PreviewElementSource | null;
}

export interface PreviewElementSource {
  readonly file: string;
  readonly line: number;
  readonly column: number | null;
}

export interface PreviewElementPickResult {
  readonly id: string;
  readonly pick: PreviewElementPick | null;
}

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const MAX_COMPONENTS = 6;

const asSource = (value: unknown): PreviewElementSource | null => {
  if (typeof value !== "object" || value === null) return null;
  const { file, line, column } = value as Record<string, unknown>;
  if (typeof file !== "string" || file === "" || !isFiniteNumber(line)) return null;
  return { file, line, column: isFiniteNumber(column) ? column : null };
};

const asComponents = (value: unknown): ReadonlyArray<string> =>
  Array.isArray(value)
    ? value
        .filter((name): name is string => typeof name === "string" && name !== "")
        .slice(0, MAX_COMPONENTS)
    : [];

const asPick = (value: unknown): PreviewElementPick | null | undefined => {
  if (value === null) return null;
  if (typeof value !== "object") return undefined;
  const { pageUrl, pageTitle, tagName, label, location, selector, text, html, rect, viewport } =
    value as Record<string, unknown>;
  const { theme, components, source } = value as Record<string, unknown>;
  if (typeof pageUrl !== "string" || typeof tagName !== "string") return undefined;
  if (typeof label !== "string" || typeof location !== "string") return undefined;
  if (typeof text !== "string" || typeof html !== "string") return undefined;
  if (pageTitle !== null && typeof pageTitle !== "string") return undefined;
  if (typeof rect !== "object" || rect === null) return undefined;
  if (typeof viewport !== "object" || viewport === null) return undefined;
  const { x, y, width, height } = rect as Record<string, unknown>;
  const { width: viewportWidth, height: viewportHeight } = viewport as Record<string, unknown>;
  if (!isFiniteNumber(x) || !isFiniteNumber(y)) return undefined;
  if (!isFiniteNumber(width) || !isFiniteNumber(height)) return undefined;
  if (!isFiniteNumber(viewportWidth) || !isFiniteNumber(viewportHeight)) return undefined;
  return {
    pageUrl,
    pageTitle,
    tagName,
    label,
    location,
    selector: typeof selector === "string" && selector !== "" ? selector : null,
    text,
    html,
    rect: { x, y, width, height },
    viewport: { width: viewportWidth, height: viewportHeight },
    theme: theme === "light" || theme === "dark" ? theme : null,
    components: asComponents(components),
    source: asSource(source),
  };
};

/** A picked element from an untrusted sender, or null when it is not one. */
export const asPreviewElementPick = (value: unknown): PreviewElementPick | null =>
  asPick(value) ?? null;

const decodePreviewElementPick = (
  message: Record<string, unknown>,
): PreviewElementPickResult | null => {
  if (message.type !== "elementPick" || typeof message.id !== "string") return null;
  const pick = asPick(message.pick);
  return pick === undefined ? null : { id: message.id, pick };
};

/**
 * The pick this viewer waits on lives in the server session that armed it, so a closed socket
 * ends it with null, the answer that session sent to the dead socket.
 */
export const trackPreviewElementPick = (
  onElementPick?: (result: PreviewElementPickResult) => void,
) => {
  let pending: string | null = null;
  return {
    sent: (input: { readonly type: string; readonly id?: unknown }) => {
      if (input.type === "pickElement" && typeof input.id === "string") pending = input.id;
      else if (input.type === "cancelPick") pending = null;
    },
    /** True when the message was a pick answer. */
    received: (message: Record<string, unknown>) => {
      const result = decodePreviewElementPick(message);
      if (!result) return false;
      if (result.id === pending) pending = null;
      onElementPick?.(result);
      return true;
    },
    withdraw: () => {
      if (pending === null) return;
      const id = pending;
      pending = null;
      onElementPick?.({ id, pick: null });
    },
  };
};
