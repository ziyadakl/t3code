import {
  asPreviewElementPick,
  type PreviewElementPick,
} from "@t3tools/client-runtime/preview/server-browser-stream";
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

export type FastViewMessage =
  | { readonly type: "location"; readonly location: FastViewLocation }
  | { readonly type: "pick"; readonly pick: PreviewElementPick }
  | { readonly type: "pick-cancelled" };

const httpUrl = (value: unknown) => {
  const url = typeof value === "string" ? URL.parse(value) : null;
  return url && (url.protocol === "http:" || url.protocol === "https:") ? url : null;
};

/**
 * A message from the framed page, or null for anything else. Only the fast view's own origin
 * and its own iframe window are trusted: any page can post to the T3 window. The page itself is
 * untrusted too, so a pick is checked field by field.
 */
export function acceptFastViewMessage(
  event: {
    readonly origin: string;
    readonly source: MessageEventSource | null;
    readonly data: unknown;
  },
  expected: { readonly origin: string; readonly source: MessageEventSource | null },
): FastViewMessage | null {
  if (event.origin !== expected.origin || !event.source || event.source !== expected.source) {
    return null;
  }
  const data = event.data;
  if (typeof data !== "object" || data === null) return null;
  const message = data as Record<string, unknown>;
  switch (message.type) {
    case "t3-preview:location": {
      if (!httpUrl(message.url)) return null;
      return {
        type: "location",
        location: {
          url: message.url as string,
          title: typeof message.title === "string" ? message.title : "",
          canGoBack: typeof message.canGoBack === "boolean" ? message.canGoBack : null,
          canGoForward: typeof message.canGoForward === "boolean" ? message.canGoForward : null,
        },
      };
    }
    case "t3-preview:pick": {
      const pick = asPreviewElementPick(message.result);
      // The comment's Page: line is the app's own address, never the fast view's listener.
      const page = pick ? httpUrl(pick.pageUrl) : null;
      if (!pick || !page || page.origin === expected.origin) return null;
      return { type: "pick", pick };
    }
    case "t3-preview:pick-cancelled":
      return { type: "pick-cancelled" };
    default:
      return null;
  }
}
