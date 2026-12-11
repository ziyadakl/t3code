// Element picking on a streamed (server) tab: the viewer asks for one pick at a time by id,
// and the server answers that id with the picked element or null when pick mode ended.

export type PreviewElementPickInput =
  | { readonly type: "pickElement"; readonly id: string }
  | { readonly type: "cancelPick" };

export interface PreviewElementPick {
  readonly pageUrl: string;
  readonly pageTitle: string | null;
  readonly tagName: string;
  readonly label: string;
  /** The element-selector trail, such as `main > section.pricing > div.card`. */
  readonly location: string;
  readonly text: string;
  /** Trimmed and pretty-printed; deep subtrees become `<!-- N more children -->`. */
  readonly html: string;
  /** Page CSS px within `viewport`. */
  readonly rect: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  readonly viewport: { readonly width: number; readonly height: number };
}

export interface PreviewElementPickResult {
  readonly id: string;
  readonly pick: PreviewElementPick | null;
}

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const asPick = (value: unknown): PreviewElementPick | null | undefined => {
  if (value === null) return null;
  if (typeof value !== "object") return undefined;
  const { pageUrl, pageTitle, tagName, label, location, text, html, rect, viewport } =
    value as Record<string, unknown>;
  if (typeof pageUrl !== "string" || typeof tagName !== "string") return undefined;
  if (typeof label !== "string" || typeof location !== "string") return undefined;
  if (typeof text !== "string" || typeof html !== "string") return undefined;
  if (pageTitle !== null && typeof pageTitle !== "string") return undefined;
  if (typeof rect !== "object" || rect === null) return undefined;
  if (typeof viewport !== "object" || viewport === null) return undefined;
  const { x, y, width, height } = rect as Record<string, unknown>;
  const { width: viewportWidth, height: viewportHeight } = viewport as Record<string, unknown>;
  if (!isFiniteNumber(x) || !isFiniteNumber(y)) return undefined;
  if (!isFiniteNumber(width) || !isFiniteNumber(height)) return undefined;
  if (!isFiniteNumber(viewportWidth) || !isFiniteNumber(viewportHeight)) return undefined;
  return {
    pageUrl,
    pageTitle,
    tagName,
    label,
    location,
    text,
    html,
    rect: { x, y, width, height },
    viewport: { width: viewportWidth, height: viewportHeight },
  };
};

/** The pick answer in a decoded stream message, or null when the message is anything else. */
export const decodePreviewElementPick = (
  message: Record<string, unknown>,
): PreviewElementPickResult | null => {
  if (message.type !== "elementPick" || typeof message.id !== "string") return null;
  const pick = asPick(message.pick);
  return pick === undefined ? null : { id: message.id, pick };
};
