// Runs in the previewed page's own JavaScript world, the only one that sees React's fibers. The
// server build inlines this module and react-grab (MIT, Aiden Bai) into one script string; see
// `pageReactInspectorScript` in vite.config.ts. This folder has its own DOM-typed tsconfig, since
// react-grab's types bring the DOM library, which the server program must not see.
import { getStack } from "react-grab/core";

import type { PageReactContext, PageReactSource } from "../pageReactInspectorScript.ts";

const MAX_COMPONENTS = 6;
// Host elements (div, span) are lowercase; a minified build's names are one or two letters.
const COMPONENT_NAME = /^[A-Z][\w$]{2,}$/;
const NONE: PageReactContext = { components: [], source: null };

/** The file part of a stack frame's URL, without scheme, origin, bundler prefix or query. */
const sourceFile = (fileName: string): string | null => {
  let file = fileName;
  if (file.startsWith("file://")) file = decodeURIComponent(file.slice("file://".length));
  else if (file.startsWith("webpack-internal:///"))
    file = file.replace(/^webpack-internal:\/\/\/(\([^)]*\)\/)?/, "");
  else if (/^https?:\/\//.test(file)) {
    try {
      file = new URL(file).pathname.replace(/^\//, "");
    } catch {
      return null;
    }
  }
  file = file.replace(/[?#].*$/, "").replace(/^\.\//, "");
  if (!file || file.includes("/node_modules/") || file.startsWith("node_modules/")) return null;
  // An unmapped chunk is not the user's file.
  if (/(^|\/)(_next|static\/chunks|assets)\//.test(file) || /\.(m|c)?js$/.test(file)) return null;
  return file;
};

export const inspectReact = async (element: Element): Promise<PageReactContext> => {
  let frames: Awaited<ReturnType<typeof getStack>>;
  try {
    frames = await getStack(element);
  } catch {
    return NONE;
  }
  // Only a development build records where each element was created; a production build's
  // names may be minified, so it gets nothing.
  if (!frames?.some((frame) => frame.fileName)) return NONE;
  const owners = frames.filter(
    (frame) => typeof frame.functionName === "string" && COMPONENT_NAME.test(frame.functionName),
  );
  let source: PageReactSource | null = null;
  for (const frame of owners) {
    const file = frame.fileName ? sourceFile(frame.fileName) : null;
    if (!file || typeof frame.lineNumber !== "number") continue;
    source = { file, line: frame.lineNumber, column: frame.columnNumber ?? null };
    break;
  }
  return {
    components: owners.slice(0, MAX_COMPONENTS).map((frame) => frame.functionName as string),
    source,
  };
};
