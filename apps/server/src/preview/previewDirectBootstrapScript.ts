// Served at /__t3/bootstrap.js by a direct preview listener and loaded first in every framed page.
// It reports where the page is to the T3 page that frames it, and takes navigation orders back.
// A string, not Function#toString: the minified server build renames and wraps functions.
// `url` is the app's own address (http://localhost:<port>/…), never the listener's.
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
  const report = () =>
    window.parent.postMessage(
      { type: "t3-preview:location", url: appUrl(), title: document.title, ...historyState() },
      PARENT_ORIGIN,
    );
  for (const method of ["pushState", "replaceState"]) {
    const original = history[method];
    history[method] = function (...args) {
      const result = original.apply(this, args);
      report();
      return result;
    };
  }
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
          (target.port === app.port && ["localhost", "127.0.0.1", "[::1]"].includes(target.hostname));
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
    }
  });
})();
`;
