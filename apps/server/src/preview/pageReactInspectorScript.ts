// The source text of an async function `(element) => PageReactContext` (see pageWorld/reactInspector.ts)
// that a picker runs in the page's own world. The build replaces this module's value with that
// function and react-grab inlined; see `pageReactInspectorScript` in vite.config.ts. This fallback,
// which only an unbuilt import sees, names no components.
export const PAGE_REACT_INSPECTOR: string = "(async () => ({ components: [], source: null }))";

export interface PageReactSource {
  /** As the bundle's source map names it: project-relative, or absolute for Turbopack. */
  readonly file: string;
  readonly line: number;
  readonly column: number | null;
}

export interface PageReactContext {
  /** Nearest first, framework plumbing left out; empty outside a React development build. */
  readonly components: ReadonlyArray<string>;
  readonly source: PageReactSource | null;
}
