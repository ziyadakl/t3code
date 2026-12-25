import {
  asPreviewElementPick,
  type PreviewElementPick,
} from "@t3tools/client-runtime/preview/server-browser-stream";
import { PREVIEW_DIRECT_ENTER_PATH } from "@t3tools/contracts/preview";
import { LOOPBACK_URL_HOSTNAMES } from "@t3tools/shared/preview";

export interface FastViewTarget {
  /** The loopback name the tab uses; the framed page reports `localhost`. */
  readonly hostname: string;
  readonly port: number;
  /** Path, query and hash of the tab URL, the `to` of the enter URL. */
  readonly path: string;
}

/** The loopback port and path a server tab URL can show in the fast view, or null. */
export function fastViewTarget(url: string): FastViewTarget | null {
  const parsed = URL.parse(url);
  if (!parsed || parsed.protocol !== "http:" || parsed.port === "") return null;
  if (!LOOPBACK_URL_HOSTNAMES.has(parsed.hostname)) return null;
  return {
    hostname: parsed.hostname,
    port: Number(parsed.port),
    path: parsed.pathname + parsed.search + parsed.hash,
  };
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
  return frame?.protocol === "http:" && !LOOPBACK_URL_HOSTNAMES.has(frame.hostname);
}

export interface FastViewLocation {
  /** The app's own address, `http://localhost:<port>/…`. */
  readonly url: string;
  readonly title: string;
  readonly canGoBack: boolean | null;
  readonly canGoForward: boolean | null;
}

export type FastViewMessage =
  | { readonly type: "location"; readonly location: FastViewLocation }
  | { readonly type: "pick"; readonly pick: PreviewElementPick }
  | { readonly type: "pick-cancelled" };

/**
 * The previewed app's own address, named with the tab's loopback host so the server tab stays on
 * its origin and `Page:` shows what the user opened; null for any other place.
 */
const appUrl = (value: unknown, app: Pick<FastViewTarget, "hostname" | "port">) => {
  const url = typeof value === "string" ? URL.parse(value) : null;
  if (!url || url.protocol !== "http:" || url.port !== String(app.port)) return null;
  if (!LOOPBACK_URL_HOSTNAMES.has(url.hostname)) return null;
  url.hostname = app.hostname;
  return url.href;
};

/**
 * A message from the framed page, or null for anything else. Only the fast view's own origin
 * and its own iframe window are trusted: any page can post to the T3 window. The page itself is
 * untrusted too: a pick is checked field by field, and every URL must be the previewed app's.
 */
export function acceptFastViewMessage(
  event: {
    readonly origin: string;
    readonly source: MessageEventSource | null;
    readonly data: unknown;
  },
  expected: {
    readonly origin: string;
    readonly source: MessageEventSource | null;
    readonly app: Pick<FastViewTarget, "hostname" | "port">;
  },
): FastViewMessage | null {
  if (event.origin !== expected.origin || !event.source || event.source !== expected.source) {
    return null;
  }
  const data = event.data;
  if (typeof data !== "object" || data === null) return null;
  const message = data as Record<string, unknown>;
  switch (message.type) {
    case "t3-preview:location": {
      const url = appUrl(message.url, expected.app);
      if (!url) return null;
      return {
        type: "location",
        location: {
          url,
          title: typeof message.title === "string" ? message.title : "",
          canGoBack: typeof message.canGoBack === "boolean" ? message.canGoBack : null,
          canGoForward: typeof message.canGoForward === "boolean" ? message.canGoForward : null,
        },
      };
    }
    case "t3-preview:pick": {
      const pick = asPreviewElementPick(message.result);
      // The comment's Page: line is the app's own address, never the fast view's listener.
      const pageUrl = pick ? appUrl(pick.pageUrl, expected.app) : null;
      if (!pick || !pageUrl) return null;
      return { type: "pick", pick: { ...pick, pageUrl } };
    }
    case "t3-preview:pick-cancelled":
      return { type: "pick-cancelled" };
    default:
      return null;
  }
}
