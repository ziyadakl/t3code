import { LOOPBACK_URL_HOSTNAMES } from "@t3tools/shared/preview";

import { ELEMENT_PICKER_SOURCE } from "./elementPickScript.ts";

// Served at /__t3/bootstrap.js by a direct preview listener and loaded first in every framed page.
// It talks only to the framing T3 page; URLs it reports are http://localhost:<port>/…, never the listener's.
// The picker runs in the page's own world; its answer is untrusted comment text the T3 page validates.
// A string, not Function#toString: the minified server build renames and wraps functions.
export const previewDirectBootstrapScript = (input: {
  /** The T3 page origin that framed this listener; the only origin messages go to or come from. */
  readonly parentOrigin: string;
  /** `http://localhost:<previewed port>`. */
  readonly appOrigin: string;
}) => String.raw`(() => {
  if (window.parent === window || window.__t3PreviewBootstrap) return;
  window.__t3PreviewBootstrap = true;
  const PARENT_ORIGIN = ${JSON.stringify(input.parentOrigin)};
  const APP_ORIGIN = ${JSON.stringify(input.appOrigin)};
  const appUrl = () => APP_ORIGIN + location.pathname + location.search + location.hash;
  const historyState = () =>
    typeof navigation === "object" && navigation && "canGoBack" in navigation
      ? { canGoBack: navigation.canGoBack, canGoForward: navigation.canGoForward }
      : {};
  const post = (message) => window.parent.postMessage(message, PARENT_ORIGIN);
  const report = () =>
    post({ type: "t3-preview:location", url: appUrl(), title: document.title, ...historyState() });
${ELEMENT_PICKER_SOURCE}
  let picking = null;
  const startPick = () => {
    if (picking) picking.replaced = true;
    const run = { replaced: false };
    picking = run;
    // The T3 page cannot style a cross-origin frame, so the crosshair it shows on video lives here.
    const cursor = document.createElement("style");
    cursor.setAttribute("data-t3-element-pick-ui", "");
    cursor.textContent = "*{cursor:crosshair!important}";
    document.documentElement.append(cursor);
    startElementPick().then((pick) => {
      cursor.remove();
      if (picking === run) picking = null;
      if (pick) post({ type: "t3-preview:pick", result: { ...pick, pageUrl: appUrl() } });
      else if (!run.replaced) post({ type: "t3-preview:pick-cancelled" });
    });
  };
  for (const method of ["pushState", "replaceState"]) {
    const original = history[method];
    history[method] = function (...args) {
      const result = original.apply(this, args);
      report();
      return result;
    };
  }
  // A page load (link, form, reload) takes the picker with it; the T3 page must stop waiting.
  addEventListener("pagehide", () => {
    if (!picking) return;
    picking = null;
    post({ type: "t3-preview:pick-cancelled" });
  });
  addEventListener("popstate", report);
  addEventListener("hashchange", report);
  addEventListener("load", report);
  addEventListener("DOMContentLoaded", report);
  addEventListener("message", (event) => {
    if (event.source !== window.parent || event.origin !== PARENT_ORIGIN) return;
    const message = event.data;
    if (!message || typeof message.type !== "string") return;
    switch (message.type) {
      case "t3-preview:navigate": {
        if (typeof message.url !== "string") return;
        let target;
        try {
          target = new URL(message.url, appUrl());
        } catch {
          return;
        }
        const app = new URL(APP_ORIGIN);
        const sameApp =
          target.origin === location.origin ||
          (target.port === app.port && ${JSON.stringify([...LOOPBACK_URL_HOSTNAMES])}.includes(target.hostname));
        if (!sameApp || !["http:", "https:"].includes(target.protocol)) return;
        location.assign(target.pathname + target.search + target.hash);
        return;
      }
      case "t3-preview:back":
        history.back();
        return;
      case "t3-preview:forward":
        history.forward();
        return;
      case "t3-preview:reload":
        location.reload();
        return;
      case "t3-preview:pick-start":
        startPick();
        return;
      case "t3-preview:pick-cancel":
        if (picking) {
          picking.replaced = true;
          globalThis.__t3ElementPick?.cancel();
        }
        return;
    }
  });
})();
`;
