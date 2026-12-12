import { PREVIEW_DIRECT_ENTER_PATH } from "@t3tools/contracts";

const FAST_VIEW_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "[::1]"]);

export interface FastViewTarget {
  readonly port: number;
  /** Path, query and hash of the tab URL, the `to` of the enter URL. */
  readonly path: string;
}

/** The loopback port and path a server tab URL can show in the fast view, or null. */
export function fastViewTarget(url: string): FastViewTarget | null {
  const parsed = URL.parse(url);
  if (!parsed || parsed.protocol !== "http:" || parsed.port === "") return null;
  if (!FAST_VIEW_HOSTS.has(parsed.hostname)) return null;
  return { port: Number(parsed.port), path: parsed.pathname + parsed.search + parsed.hash };
}

export function fastViewEnterUrl(input: {
  readonly origin: string;
  readonly ticket: string;
  readonly path: string;
  readonly parentOrigin: string;
}): string {
  const url = new URL(PREVIEW_DIRECT_ENTER_PATH, input.origin);
  url.searchParams.set("ticket", input.ticket);
  url.searchParams.set("to", input.path);
  url.searchParams.set("parent", input.parentOrigin);
  return url.href;
}

/** An https page cannot frame plain http, except a loopback host the browser trusts. */
export function fastViewBlockedByMixedContent(pageProtocol: string, origin: string): boolean {
  if (pageProtocol !== "https:") return false;
  const frame = URL.parse(origin);
  return frame?.protocol === "http:" && !FAST_VIEW_HOSTS.has(frame.hostname);
}

export interface FastViewLocation {
  /** The app's own address, `http://localhost:<port>/…`. */
  readonly url: string;
  readonly title: string;
  readonly canGoBack: boolean | null;
  readonly canGoForward: boolean | null;
}

/**
 * The framed page's location report, or null for anything else. Only the fast view's own origin
 * and its own iframe window are trusted: any page can post to the T3 window.
 */
export function acceptFastViewMessage(
  event: {
    readonly origin: string;
    readonly source: MessageEventSource | null;
    readonly data: unknown;
  },
  expected: { readonly origin: string; readonly source: MessageEventSource | null },
): FastViewLocation | null {
  if (event.origin !== expected.origin || !event.source || event.source !== expected.source) {
    return null;
  }
  const data = event.data;
  if (typeof data !== "object" || data === null) return null;
  const message = data as Record<string, unknown>;
  if (message.type !== "t3-preview:location" || typeof message.url !== "string") return null;
  const url = URL.parse(message.url);
  if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) return null;
  return {
    url: message.url,
    title: typeof message.title === "string" ? message.title : "",
    canGoBack: typeof message.canGoBack === "boolean" ? message.canGoBack : null,
    canGoForward: typeof message.canGoForward === "boolean" ? message.canGoForward : null,
  };
}
