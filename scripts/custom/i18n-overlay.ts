#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- A one-shot catalog tool; synchronous Node APIs keep it small.
// The fork's own UI strings live in `apps/<app>/src/i18n/custom/translations/<locale>.json`, beside
// Upstream's catalogs in `apps/<app>/src/i18n/translations`, which stay exactly Upstream's so a
// sync never conflicts on them. Each app loads `{ ...upstream, ...fork }`.
//
//   node scripts/custom/i18n-overlay.ts generate   after wrapping strings, instead of `vp run i18n:generate`:
//                                                  rewrites the fork catalogs; a new key holds its English
//                                                  text, so translate it there
//   node scripts/custom/i18n-overlay.ts check      `vp run i18n:check` in the fork: fails when a fork
//                                                  catalog would change
//
// Both run `gt generate` (offline) on a temp copy of Upstream's catalogs merged with the fork's, then
// keep in the fork catalog every key whose value Upstream's catalog lacks or holds differently.
// Upstream keys the fork's source no longer uses stay in Upstream's catalog, unused.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

export type Catalog = Readonly<Record<string, unknown>>;

/** The keys of a `gt generate` result that Upstream's catalog lacks or translates differently. */
export function forkCatalog(generated: Catalog, upstream: Catalog): Catalog {
  return Object.fromEntries(
    Object.entries(generated).filter(
      ([key, value]) =>
        !Object.hasOwn(upstream, key) || !NodeUtil.isDeepStrictEqual(upstream[key], value),
    ),
  );
}

const APPS = ["apps/web", "apps/mobile", "apps/desktop"];
const UPSTREAM_DIR = "src/i18n/translations";
const FORK_DIR = "src/i18n/custom/translations";

const readCatalog = (file: string): Catalog =>
  NodeFS.existsSync(file) ? JSON.parse(NodeFS.readFileSync(file, "utf8")) : {};

function main(mode: string): void {
  const root = NodePath.resolve(import.meta.dirname, "../..");
  if (mode === "generate") {
    const dirs = APPS.map((app) => NodePath.join(app, UPSTREAM_DIR));
    const dirty = NodeChildProcess.spawnSync("git", ["diff", "--quiet", "--", ...dirs], {
      cwd: root,
    });
    if (dirty.status !== 0) {
      console.error(
        `Upstream's catalogs have unstaged changes (${dirs.join(", ")}). Restore them first ` +
          "(git checkout -- <dir>): the fork's strings belong in src/i18n/custom/translations.",
      );
      process.exitCode = 1;
      return;
    }
  }
  const written: string[] = [];
  const drifted: string[] = [];
  for (const app of APPS) {
    const appDir = NodePath.join(root, app);
    const config = JSON.parse(NodeFS.readFileSync(NodePath.join(appDir, "gt.config.json"), "utf8"));
    const locales: string[] = [config.defaultLocale, ...config.locales];
    const temp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "i18n-overlay-"));
    try {
      for (const locale of locales) {
        const merged = {
          ...readCatalog(NodePath.join(appDir, UPSTREAM_DIR, `${locale}.json`)),
          ...readCatalog(NodePath.join(appDir, FORK_DIR, `${locale}.json`)),
        };
        NodeFS.writeFileSync(NodePath.join(temp, `${locale}.json`), JSON.stringify(merged));
      }
      config.files.gt.output = NodePath.join(temp, "[locale].json");
      NodeFS.writeFileSync(NodePath.join(temp, "gt.config.json"), JSON.stringify(config));
      // Through Node, as scripts/i18n-check.ts does: the `.bin/gt` shim is a shell script.
      const gt = NodeChildProcess.spawnSync(
        process.execPath,
        [
          "node_modules/gt/bin/main.js",
          "generate",
          "--config",
          NodePath.join(temp, "gt.config.json"),
        ],
        { cwd: appDir, encoding: "utf8" },
      );
      // Unparsed source files make `gt generate` keep every saved key, which would hide drift.
      if (gt.status !== 0 || /could not be parsed/.test(gt.stdout + gt.stderr)) {
        console.error(`${app}: gt generate failed\n${gt.stdout}${gt.stderr}`);
        process.exitCode = 1;
        continue;
      }
      for (const locale of locales) {
        const forkFile = NodePath.join(appDir, FORK_DIR, `${locale}.json`);
        const next = forkCatalog(
          readCatalog(NodePath.join(temp, `${locale}.json`)),
          readCatalog(NodePath.join(appDir, UPSTREAM_DIR, `${locale}.json`)),
        );
        if (NodeUtil.isDeepStrictEqual(next, readCatalog(forkFile))) continue;
        const relative = NodePath.relative(root, forkFile);
        if (mode === "generate") {
          NodeFS.mkdirSync(NodePath.dirname(forkFile), { recursive: true });
          NodeFS.writeFileSync(forkFile, `${JSON.stringify(next, null, 2)}\n`);
          written.push(relative);
        } else drifted.push(relative);
      }
    } finally {
      NodeFS.rmSync(temp, { recursive: true, force: true });
    }
  }
  if (written.length > 0) {
    NodeChildProcess.spawnSync("vp", ["fmt", ...written], {
      cwd: root,
      stdio: "inherit",
      env: {
        ...process.env,
        PATH: `${NodePath.join(root, "node_modules/.bin")}:${process.env.PATH}`,
      },
    });
    console.log(`Wrote ${written.join(", ")}. Translate any English values in them.`);
  }
  if (drifted.length > 0) {
    console.error(
      `Fork catalogs are out of date: ${drifted.join(", ")}.\n` +
        "Run `node scripts/custom/i18n-overlay.ts generate`, then translate any new keys there.",
    );
    process.exitCode = 1;
  } else if (process.exitCode !== 1) {
    console.log(
      `i18n catalogs (Upstream's plus the fork's) match the source in ${APPS.join(", ")}.`,
    );
  }
}

if (import.meta.main) {
  const mode = process.argv[2];
  if (mode === "generate" || mode === "check") main(mode);
  else {
    console.error("Usage: node scripts/custom/i18n-overlay.ts generate|check");
    process.exitCode = 1;
  }
}
