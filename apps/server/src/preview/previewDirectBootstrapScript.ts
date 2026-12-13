import { LOOPBACK_URL_HOSTNAMES } from "@t3tools/shared/preview";

import { ELEMENT_PICKER_SOURCE } from "./elementPickScript.ts";
import { PAGE_REACT_INSPECTOR } from "./pageReactInspectorScript.ts";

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

  // --- App-origin URLs: begin ---
  // App code that builds absolute URLs to its real origin (NextAuth, absolute links, HMR clients)
  // would leave the listener for the viewer's own localhost; send them to the listener instead.
  const APP_PORT = new URL(APP_ORIGIN).port;
  const LOOPBACK_HOSTNAMES = ${JSON.stringify([...LOOPBACK_URL_HOSTNAMES])};
  const toListener = (value) => {
    let url;
    try {
      url = new URL(String(value), document.baseURI);
    } catch {
      return undefined;
    }
    if (url.port !== APP_PORT || !LOOPBACK_HOSTNAMES.includes(url.hostname)) return undefined;
    const rest = url.pathname + url.search + url.hash;
    if (url.protocol === "http:") return location.origin + rest;
    if (url.protocol === "ws:") return location.origin.replace(/^http/u, "ws") + rest;
    return undefined;
  };
  const mapUrl = (value) => toListener(value) ?? value;
  const nativeFetch = window.fetch;
  window.fetch = function (input, init) {
    const mapped = toListener(input instanceof Request ? input.url : input);
    if (mapped) input = input instanceof Request ? new Request(mapped, input) : mapped;
    return nativeFetch.call(this, input, init);
  };
  const nativeOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    return nativeOpen.call(this, method, mapUrl(url), ...rest);
  };
  for (const name of ["WebSocket", "EventSource"]) {
    const Native = window[name];
    if (typeof Native !== "function") continue;
    window[name] = class extends Native {
      constructor(url, ...rest) {
        super(mapUrl(url), ...rest);
      }
    };
  }
  for (const method of ["pushState", "replaceState"]) {
    const original = history[method];
    history[method] = function (state, title, ...url) {
      return original.call(this, state, title, ...url.map(mapUrl));
    };
  }
  // A form's action is read after its submit event, so rewriting it there redirects a POST too.
  const mapFormAction = (form, submitter) => {
    const owner = submitter?.hasAttribute?.("formaction") ? submitter : form;
    const attribute = owner === form ? "action" : "formaction";
    const mapped = toListener(owner.getAttribute(attribute) ?? "");
    if (mapped) owner.setAttribute(attribute, mapped);
  };
  addEventListener("submit", (event) => mapFormAction(event.target, event.submitter), true);
  const nativeSubmit = HTMLFormElement.prototype.submit;
  HTMLFormElement.prototype.submit = function () {
    mapFormAction(this);
    return nativeSubmit.call(this);
  };
  if (typeof navigation === "object" && navigation) {
    // Catches location.href, location.assign, links and Next's router; history traversals pass.
    navigation.addEventListener("navigate", (event) => {
      if (event.navigationType === "traverse" || !event.cancelable || event.formData) return;
      const mapped = toListener(event.destination.url);
      if (!mapped) return;
      event.preventDefault();
      if (event.navigationType === "replace") location.replace(mapped);
      else location.assign(mapped);
    });
  } else {
    addEventListener(
      "click",
      (event) => {
        const link = event.target instanceof Element ? event.target.closest("a[href], area[href]") : null;
        const mapped = link && toListener(link.getAttribute("href"));
        if (mapped) link.setAttribute("href", mapped);
      },
      true,
    );
  }
  // --- App-origin URLs: end ---

${ELEMENT_PICKER_SOURCE}
  // The page's own world sees React's fibers: name the components and the line behind the pick.
  const inspectReact = ${PAGE_REACT_INSPECTOR};
  const reactContext = async () => {
    const element = globalThis.__t3PickedElement;
    globalThis.__t3PickedElement = undefined;
    if (!element) return { components: [], source: null };
    try {
      return await inspectReact(element);
    } catch {
      return { components: [], source: null };
    }
  };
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
    startElementPick().then(async (pick) => {
      cursor.remove();
      if (picking === run) picking = null;
      if (!pick) {
        if (!run.replaced) post({ type: "t3-preview:pick-cancelled" });
        return;
      }
      const pageUrl = appUrl();
      post({ type: "t3-preview:pick", result: { ...pick, ...(await reactContext()), pageUrl } });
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
          (target.port === app.port && LOOPBACK_HOSTNAMES.includes(target.hostname));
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
