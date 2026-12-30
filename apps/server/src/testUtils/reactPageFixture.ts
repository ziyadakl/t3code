// oxlint-disable effecttsgo/node-builtin-import -- Test fixtures write the app's source files to a temp dir.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { Rolldown } from "vite-plus/pack";

// A small React 19 app, bundled the way a dev server or `next build` would ship it. Line numbers
// below are what a pick must report, so edit both together.
const TILE_SOURCE = `import { useState } from "react";

export function ClosedVolumeTile({ label, value }) {
  const [hover, setHover] = useState(false);
  return (
    <div className="border transition-colors" style={{ padding: 12 }} onMouseEnter={() => setHover(true)}>
      <span>{label}</span>
      <strong>{hover ? value + "!" : value}</strong>
    </div>
  );
}

export function TileGrid() {
  return (
    <section className="tiles">
      <ClosedVolumeTile label="CLOSED VOLUME" value="$0" />
      <ClosedVolumeTile label="OPEN DEALS" value="12" />
    </section>
  );
}
`;

const PAGE_SOURCE = `import { StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { TileGrid } from "./Tile.tsx";

function TrackerPage() {
  return (
    <main>
      <h1>Tracker</h1>
      <TileGrid />
    </main>
  );
}

function ThemeProvider({ children }) {
  return children;
}

createRoot(document.getElementById("root")).render(
  <StrictMode>
    <ThemeProvider>
      <Suspense>
        <TrackerPage />
      </Suspense>
    </ThemeProvider>
  </StrictMode>,
);
`;

/** Where the first tile's `<div>` is written in Tile.tsx. */
export const TILE_DIV_LINE = 6;
/** Its column as React's development JSX reports it: Rolldown counts columns from 0. */
export const TILE_DIV_COLUMN = 4;

export interface ReactPageFixture {
  readonly mode: "development" | "production";
  /** The project folder the app was built from; the dev bundle's source map names files in it. */
  readonly root: string;
  readonly script: string;
  /** Absent for the production build, which ships no map. */
  readonly sourceMap: string | null;
}

/** Bundles the app as a development build with a source map, or as a minified production one. */
export const buildReactPageFixture = async (mode: "development" | "production") => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-react-page-"));
  const app = NodePath.join(root, "app", "tracker");
  await NodeFSP.mkdir(app, { recursive: true });
  await NodeFSP.writeFile(NodePath.join(app, "Tile.tsx"), TILE_SOURCE);
  await NodeFSP.writeFile(NodePath.join(app, "page.tsx"), PAGE_SOURCE);
  const development = mode === "development";
  const bundle = await Rolldown.rolldown({
    input: NodePath.join(app, "page.tsx"),
    platform: "browser",
    // The app's own folder has no node_modules; React comes from this package's.
    resolve: {
      modules: [NodePath.join(import.meta.dirname, "../../node_modules"), "node_modules"],
    },
    transform: {
      jsx: { runtime: "automatic", development },
      define: { "process.env.NODE_ENV": JSON.stringify(mode) },
    },
  });
  try {
    const { output } = await bundle.generate({
      format: "iife",
      minify: !development,
      sourcemap: development ? "hidden" : false,
      // Absolute sources, as Turbopack writes them.
      sourcemapPathTransform: (relative, mapPath) =>
        `file://${NodePath.resolve(NodePath.dirname(mapPath), relative)}`,
    });
    const chunk = output[0];
    return {
      mode,
      root,
      script: development ? `${chunk.code}\n//# sourceMappingURL=app.js.map\n` : chunk.code,
      sourceMap: development && chunk.map ? chunk.map.toString() : null,
    } satisfies ReactPageFixture;
  } finally {
    await bundle.close();
  }
};

export const removeReactPageFixture = (fixture: ReactPageFixture) =>
  NodeFSP.rm(fixture.root, { recursive: true, force: true });

// Dev servers load React Refresh first (Next, Vite's React plugin), which installs this hook.
const REFRESH_HOOK = `window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
  renderers: new Map(), supportsFiber: true,
  inject(renderer) { const id = this.renderers.size + 1; this.renderers.set(id, renderer); return id; },
  onScheduleFiberRoot() {}, onCommitFiberRoot() {}, onCommitFiberUnmount() {},
};`;

/** The page shell that loads `/app.js`; `html.dark` sets the dark theme. */
export const reactPageHtml = (mode: "development" | "production") =>
  `<!doctype html><html class="dark"><head><title>Tracker</title></head><body><div id="root"></div>
${mode === "development" ? `<script>${REFRESH_HOOK}</script>` : ""}<script src="/app.js"></script></body></html>`;
