// Location, text and trimmed HTML are byte-for-byte github.com/ziyadakl/element-selector (lib/*.js).
// A string, not Function#toString: the minified server build renames and wraps functions.
// Statements that define `startElementPick()`, which resolves to one pick (those parts, page,
// label, rect, viewport), or null on cancel. Streamed tabs and the direct preview share it.
export const ELEMENT_PICKER_SOURCE = String.raw`
  const UI_ATTR = "data-t3-element-pick-ui";
  const GENERATED_CLASS_RE = /^(ng-|_ng|css-[a-z0-9]{4,}$|sc-[A-Za-z0-9]+$)/;
  const GENERATED_ID_RE = /^(base-ui-|radix-|headlessui-|mui-|react-aria-|:r|_r_)|^[a-f0-9]{12,}$/i;
  const TESTID_ATTRS = ["data-testid", "data-test", "data-test-id", "data-cy"];
  const TAILWIND_BARE_UTILITIES = new Set([
    "flex", "grid", "block", "inline", "inline-block", "inline-flex", "hidden",
    "contents", "table", "inline-grid", "flow-root", "list-item",
    "relative", "absolute", "fixed", "sticky", "static",
    "isolate", "truncate", "container", "transform", "transition",
    "overflow-hidden", "overflow-auto", "overflow-scroll", "overflow-visible",
    "overscroll-none", "overscroll-contain",
    "flex-row", "flex-col", "flex-wrap", "flex-nowrap", "flex-1",
    "flex-auto", "flex-none", "flex-shrink", "flex-grow",
    "items-center", "items-start", "items-end", "items-baseline", "items-stretch",
    "justify-center", "justify-start", "justify-end", "justify-between",
    "justify-around", "justify-evenly", "self-auto", "self-start", "self-end",
    "self-center", "self-stretch",
    "cursor-pointer", "cursor-default", "cursor-not-allowed",
    "pointer-events-none", "pointer-events-auto",
    "invisible", "visible", "sr-only", "not-sr-only",
    "select-none", "select-text", "select-all",
    "whitespace-nowrap", "whitespace-pre", "whitespace-pre-wrap",
    "antialiased", "subpixel-antialiased",
    "appearance-none", "box-border", "box-content",
    "list-none", "list-disc", "list-decimal",
    "border", "rounded", "shadow", "ring", "outline", "outline-none", "outline-hidden",
    "overflow-x-auto", "overflow-y-auto", "overflow-x-hidden", "overflow-y-hidden",
    "overflow-x-scroll", "overflow-y-scroll", "overflow-x-visible", "overflow-y-visible",
    "overflow-clip", "overflow-x-clip", "overflow-y-clip",
    "grow", "shrink",
    "italic", "not-italic", "underline", "overline", "line-through", "no-underline",
    "uppercase", "lowercase", "capitalize", "normal-case",
  ]);
  const TAILWIND_PREFIX_RE = /^(p|px|py|pt|pb|pl|pr|m|mx|my|mt|mb|ml|mr|w|h|min-w|min-h|max-w|max-h|gap|gap-x|gap-y|space-x|space-y|text|font|bg|border|border-x|border-y|border-t|border-b|border-l|border-r|rounded|ring|ring-offset|shadow|opacity|z|top|right|bottom|left|inset|inset-x|inset-y|size|leading|tracking|duration|delay|ease|rotate|scale|translate-x|translate-y|skew-x|skew-y|order|grid-cols|grid-rows|col|col-span|row|row-span|from|to|via|fill|stroke|outline|outline-offset|decoration|indent|columns|aspect|object|place-items|place-content|place-self|basis|grow|shrink|line-clamp|divide|divide-x|divide-y|accent|caret|scroll-m|scroll-p|will-change|break|transition|animate)-./;
  const FRAMEWORK_ATTRIBUTE_RULES = [
    { pattern: /^_ng(host|content)-/i },
    { pattern: /^ng-reflect-/i },
    { name: "ng-version" },
    { pattern: /^data-v-/i, requireEmptyValue: true },
    { name: "data-reactroot" },
    { name: "data-reactid" },
  ];
  const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "TEMPLATE", "NOSCRIPT"]);
  const BLOCK_TAGS = new Set([
    "ADDRESS", "ARTICLE", "ASIDE", "BLOCKQUOTE", "BUTTON", "CANVAS",
    "CAPTION", "COL", "COLGROUP", "DD", "DETAILS", "DIALOG", "DIR",
    "DIV", "DL", "DT", "FIELDSET", "FIGCAPTION", "FIGURE", "FOOTER",
    "FORM", "H1", "H2", "H3", "H4", "H5", "H6", "HEADER", "HGROUP",
    "HR", "LI", "MAIN", "MENU", "NAV", "OL", "P", "PRE", "SECTION",
    "SUMMARY", "TABLE", "TBODY", "TD", "TFOOT", "TH", "THEAD", "TR",
    "UL",
  ]);
  const VOID_ELEMENTS = new Set([
    "area", "base", "br", "col", "embed", "hr", "img", "input",
    "link", "meta", "param", "source", "track", "wbr",
  ]);

  const isTailwindUtility = (cls) => {
    if (/^(group|peer)\/\S+/.test(cls)) return false;
    if (cls === "group" || cls === "peer") return true;
    if (cls.includes(":")) return true;
    if (cls.includes("[")) return true;
    if (cls.startsWith("!") || cls.endsWith("!")) return true;
    if (TAILWIND_BARE_UTILITIES.has(cls)) return true;
    return TAILWIND_PREFIX_RE.test(cls);
  };

  const elementLabel = (el, options) => {
    const maxClasses = options.maxClasses ?? 3;
    const filterGenerated = options.filterGenerated === true;
    const idSuppressesClasses = options.idSuppressesClasses === true;
    const tag = el.tagName.toLowerCase();
    if (options.preferSemantic === true) {
      for (const attr of TESTID_ATTRS) {
        const val = el.getAttribute(attr);
        if (val) return tag + "[" + attr + '="' + val + '"]';
      }
      if (el.id && !GENERATED_ID_RE.test(el.id)) {
        if (idSuppressesClasses) return tag + "#" + el.id;
        let idLabel = tag + "#" + el.id;
        const idKept = [];
        for (const cls of el.classList) {
          if (filterGenerated && GENERATED_CLASS_RE.test(cls)) continue;
          idKept.push(cls);
          if (idKept.length === maxClasses) break;
        }
        for (const c of idKept) idLabel += "." + c;
        return idLabel;
      }
      const slot = el.getAttribute("data-slot");
      if (slot) return tag + '[data-slot="' + slot + '"]';
      const kept = [];
      for (const cls of el.classList) {
        if (filterGenerated && GENERATED_CLASS_RE.test(cls)) continue;
        if (isTailwindUtility(cls)) continue;
        kept.push(cls);
        if (kept.length === maxClasses) break;
      }
      let label = tag;
      for (const c of kept) label += "." + c;
      return label;
    }
    if (el.id && idSuppressesClasses) return tag + "#" + el.id;
    let label = tag;
    if (el.id) label += "#" + el.id;
    const kept = [];
    for (const cls of el.classList) {
      if (filterGenerated && GENERATED_CLASS_RE.test(cls)) continue;
      kept.push(cls);
      if (kept.length === maxClasses) break;
    }
    for (const c of kept) label += "." + c;
    return label;
  };

  const buildLocationTrail = (element) => {
    const maxDepth = 4;
    const tag = element.tagName ? element.tagName.toLowerCase() : "";
    if (tag === "html") return "html";
    if (tag === "body") return "body";
    const segments = [];
    let current = element;
    while (current && segments.length < maxDepth) {
      const t = current.tagName ? current.tagName.toLowerCase() : "";
      if (t === "html" || t === "body") break;
      segments.push(
        elementLabel(current, {
          maxClasses: 2,
          filterGenerated: true,
          idSuppressesClasses: true,
          preferSemantic: true,
        }),
      );
      current = current.parentElement;
    }
    return segments.reverse().join(" > ");
  };

  // Matches only this element, where the trail matches every repeated card: the agent finds it
  // with querySelector, and the server tab crops a fast-view comment with it. Stable names first
  // (id, test id, aria-label, form name), then classes, then nth-of-type; the picker's UI never counts.
  const quoteAttr = (value) => '"' + String(value).replace(/["\\]/g, "\\$&") + '"';
  const anchorOf = (el) => {
    if (el.id && !GENERATED_ID_RE.test(el.id)) return "#" + CSS.escape(el.id);
    for (const attr of TESTID_ATTRS) {
      const val = el.getAttribute(attr);
      if (val) return "[" + attr + "=" + quoteAttr(val) + "]";
    }
    const tag = CSS.escape(el.localName);
    const ariaLabel = el.getAttribute("aria-label");
    if (ariaLabel) {
      const role = el.getAttribute("role");
      return tag + (role ? "[role=" + quoteAttr(role) + "]" : "") + "[aria-label=" + quoteAttr(ariaLabel) + "]";
    }
    const name = el.getAttribute("name");
    if (name && /^(input|select|textarea|button|form|fieldset)$/.test(el.localName)) {
      return tag + "[name=" + quoteAttr(name) + "]";
    }
    return null;
  };
  const matchesOutsidePicker = (selector) => {
    try {
      return [...document.querySelectorAll(selector)].filter((el) => !el.hasAttribute(UI_ATTR));
    } catch {
      return [];
    }
  };
  const stepFor = (el) => {
    const anchor = anchorOf(el);
    if (anchor) return anchor;
    let step = CSS.escape(el.localName);
    let kept = 0;
    for (const cls of el.classList) {
      if (GENERATED_CLASS_RE.test(cls) || isTailwindUtility(cls)) continue;
      step += "." + CSS.escape(cls);
      if (++kept === 2) break;
    }
    return step;
  };
  const uniqueSelector = (element) => {
    const steps = [];
    for (let el = element; el && el.nodeType === 1; el = el.parentElement) {
      let step = stepFor(el);
      const parent = el.parentElement;
      if (parent) {
        const siblings = [...parent.children].filter((child) => !child.hasAttribute(UI_ATTR));
        if (siblings.filter((child) => child.matches(step)).length > 1) {
          const sameTag = siblings.filter((child) => child.localName === el.localName);
          step += ":nth-of-type(" + (sameTag.indexOf(el) + 1) + ")";
        }
      }
      steps.unshift(step);
      const selector = steps.join(" > ");
      const matches = matchesOutsidePicker(selector);
      if (matches.length === 1 && matches[0] === element) return selector;
    }
    return steps.join(" > ");
  };

  // The page's own color scheme: a dark or light class or data-theme on <html> wins over the system's.
  const themeOf = () => {
    const root = document.documentElement;
    for (const theme of ["dark", "light"]) {
      if (root.classList.contains(theme) || root.getAttribute("data-theme") === theme) return theme;
    }
    return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  };

  const isHiddenInline = (el) => {
    if (el.hasAttribute("hidden")) return true;
    const style = el.getAttribute("style") || "";
    return /display\s*:\s*none/i.test(style) || /visibility\s*:\s*hidden/i.test(style);
  };
  const walkText = (node, parts, depth) => {
    if (depth > 1000) return;
    if (node.nodeType === 3) {
      parts.push(node.nodeValue);
      return;
    }
    if (node.nodeType !== 1) return;
    const tag = node.tagName;
    if (SKIP_TAGS.has(tag) || isHiddenInline(node)) return;
    if (BLOCK_TAGS.has(tag)) parts.push(" ");
    for (const child of node.childNodes) walkText(child, parts, depth + 1);
    if (BLOCK_TAGS.has(tag)) parts.push(" ");
  };
  const normalizeVisibleText = (rawText) => {
    const maxLength = 200;
    const collapsed = rawText.replace(/\s+/g, " ").trim();
    if (collapsed.length <= maxLength) return collapsed;
    let cut = collapsed.slice(0, maxLength);
    const spaceIdx = cut.lastIndexOf(" ", maxLength - 1);
    if (spaceIdx >= Math.max(0, maxLength - 15)) cut = cut.slice(0, spaceIdx);
    return cut + "…";
  };
  const extractVisibleText = (element) => {
    let raw;
    if (typeof element.innerText === "string" && element.innerText.length > 0) {
      raw = element.innerText;
    } else {
      const parts = [];
      walkText(element, parts, 0);
      raw = parts.join("");
    }
    return normalizeVisibleText(raw);
  };

  const isFrameworkAttribute = (name, value) => {
    const lower = name.toLowerCase();
    for (const rule of FRAMEWORK_ATTRIBUTE_RULES) {
      if (rule.requireEmptyValue && value !== "") continue;
      if (rule.name && lower === rule.name.toLowerCase()) return true;
      if (rule.pattern && rule.pattern.test(name)) return true;
    }
    return false;
  };
  const stripFrameworkAttributes = (clonedEl) => {
    for (const el of [clonedEl, ...clonedEl.querySelectorAll("*")]) {
      for (const attr of Array.from(el.attributes)) {
        if (isFrameworkAttribute(attr.name, attr.value)) el.removeAttribute(attr.name);
      }
      const id = el.getAttribute("id");
      if (id && GENERATED_ID_RE.test(id)) el.removeAttribute("id");
    }
  };

  const trimWalk = (el, depth, maxDepth, maxChildren) => {
    const elChildren = [...el.childNodes].filter((n) => n.nodeType === 1);
    if (depth === maxDepth) {
      if (elChildren.length > 0) {
        while (el.firstChild) el.removeChild(el.firstChild);
        el.appendChild(el.ownerDocument.createComment(" " + elChildren.length + " more children "));
      }
      return;
    }
    if (elChildren.length > maxChildren) {
      const keep = elChildren.slice(0, maxChildren);
      const removed = elChildren.length - maxChildren;
      while (el.firstChild) el.removeChild(el.firstChild);
      for (const child of keep) el.appendChild(child);
      el.appendChild(el.ownerDocument.createComment(" " + removed + " more children "));
      for (const child of keep) trimWalk(child, depth + 1, maxDepth, maxChildren);
      return;
    }
    for (const child of elChildren) trimWalk(child, depth + 1, maxDepth, maxChildren);
  };

  const escapeAttr = (str) =>
    String(str).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const escapeText = (str) =>
    String(str).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const collapseWS = (str) => str.replace(/\s+/g, " ").trim();
  const capText = (collapsed, maxTextLength) => {
    if (collapsed.length <= maxTextLength) return escapeText(collapsed);
    const headLen = Math.floor(maxTextLength * 0.6);
    const tailLen = maxTextLength - headLen;
    const omitted = collapsed.length - headLen - tailLen;
    return (
      escapeText(collapsed.slice(0, headLen)) +
      " <!-- " + omitted + " characters omitted --> " +
      escapeText(collapsed.slice(-tailLen))
    );
  };
  const serializeNode = (node, indent, prefix, maxTextLength) => {
    const type = node.nodeType;
    if (type === 3) {
      const collapsed = collapseWS(node.nodeValue);
      return collapsed ? capText(collapsed, maxTextLength) : null;
    }
    if (type === 8) return "<!-- " + collapseWS(node.nodeValue) + " -->";
    if (type !== 1) return null;
    const tag = node.tagName.toLowerCase();
    const parts = [];
    for (let i = 0; i < node.attributes.length; i++) {
      const attr = node.attributes[i];
      parts.push(attr.name + '="' + escapeAttr(attr.value) + '"');
    }
    const openTag = "<" + tag + (parts.length ? " " + parts.join(" ") : "") + ">";
    if (VOID_ELEMENTS.has(tag)) return openTag;
    const cls = (node.getAttribute && node.getAttribute("class")) || "";
    if (tag === "svg" && cls.split(/\s+/).some((c) => c === "lucide" || c.startsWith("lucide-"))) {
      return openTag + "\n" + prefix + indent + "<!-- icon drawing omitted -->\n" + prefix + "</" + tag + ">";
    }
    const childNodes = node.childNodes;
    let hasElementOrComment = false;
    for (let i = 0; i < childNodes.length; i++) {
      const t = childNodes[i].nodeType;
      if (t === 1 || t === 8) {
        hasElementOrComment = true;
        break;
      }
    }
    if (!hasElementOrComment) {
      let text = "";
      for (let i = 0; i < childNodes.length; i++) {
        if (childNodes[i].nodeType === 3) text += childNodes[i].nodeValue;
      }
      const collapsed = collapseWS(text);
      if (!collapsed) return openTag + "</" + tag + ">";
      return openTag + capText(collapsed, maxTextLength) + "</" + tag + ">";
    }
    const childPrefix = prefix + indent;
    const lines = [];
    for (let i = 0; i < childNodes.length; i++) {
      const rendered = serializeNode(childNodes[i], indent, childPrefix, maxTextLength);
      if (rendered !== null) lines.push(childPrefix + rendered);
    }
    if (lines.length === 0) return openTag + "</" + tag + ">";
    return openTag + "\n" + lines.join("\n") + "\n" + prefix + "</" + tag + ">";
  };

  // Same steps as the extension's buildPayload; T3 lays the parts out as an annotation chip.
  const describe = (element) => {
    const location = buildLocationTrail(element);
    const text = extractVisibleText(element);
    const clone = element.cloneNode(true);
    stripFrameworkAttributes(clone);
    trimWalk(clone, 0, 2, 20);
    return { location, text, html: serializeNode(clone, "  ", "", 400) ?? "" };
  };

  const startElementPick = () => {
    const previous = globalThis.__t3ElementPick;
    if (previous) previous.cancel();

    return new Promise((resolve) => {
      let done = false;
      let current = null;
      let trail = [];
      const outline = document.createElement("div");
      const label = document.createElement("div");
      outline.setAttribute(UI_ATTR, "");
      label.setAttribute(UI_ATTR, "");
      outline.style.cssText =
        "position:fixed;box-sizing:border-box;border:2px solid #4f46e5;background:rgba(79,70,229,0.1);pointer-events:none;z-index:2147483646;display:none";
      label.style.cssText =
        "position:fixed;font:bold 11px/20px ui-monospace,monospace;color:#fff;background:#4f46e5;padding:1px 5px;border-radius:3px;white-space:nowrap;pointer-events:none;z-index:2147483647;display:none;max-width:300px;overflow:hidden;text-overflow:ellipsis";

      const reposition = () => {
        if (!current || !current.isConnected) return;
        const rect = current.getBoundingClientRect();
        outline.style.top = rect.top + "px";
        outline.style.left = rect.left + "px";
        outline.style.width = rect.width + "px";
        outline.style.height = rect.height + "px";
        outline.style.display = "block";
        label.textContent = elementLabel(current, { maxClasses: 3 });
        label.style.top = (rect.top >= 26 ? rect.top - 24 : rect.bottom + 2) + "px";
        label.style.left = rect.left + "px";
        label.style.display = "block";
      };
      const show = (el) => {
        current = el;
        reposition();
      };
      const targetAt = (x, y) => {
        const el = document.elementFromPoint(x, y);
        return el && !el.hasAttribute(UI_ATTR) ? el : null;
      };
      const swallow = (event) => {
        event.preventDefault();
        event.stopImmediatePropagation();
      };
      const onMove = (event) => {
        const el = targetAt(event.clientX, event.clientY);
        if (el && el !== current) {
          trail = [];
          show(el);
        }
      };
      // A key the picker answers stops at both halves; the page hears neither its keydown nor
      // its keyup. A key that ends the pick lets go of its keyup after the listeners are gone,
      // so that keyup gets a one-shot catch of its own.
      const PICK_KEYS = ["Escape", "Enter", "ArrowUp", "ArrowDown"];
      const onKeyUp = (event) => {
        if (PICK_KEYS.includes(event.key)) swallow(event);
      };
      const swallowNextKeyUp = (key) => {
        const once = (event) => {
          if (event.key !== key) return;
          swallow(event);
          window.removeEventListener("keyup", once, true);
        };
        window.addEventListener("keyup", once, true);
      };
      const onKey = (event) => {
        if (event.key === "Escape") {
          swallow(event);
          swallowNextKeyUp(event.key);
          finish(null);
          return;
        }
        // The extension's Enter: picks the highlighted element, the one the arrows reached too.
        if (event.key === "Enter") {
          swallow(event);
          if (current) {
            swallowNextKeyUp(event.key);
            pick(current);
          }
          return;
        }
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        swallow(event);
        if (!current) return;
        if (event.key === "ArrowUp") {
          const parent = current.parentElement;
          if (parent && parent.tagName !== "HTML") {
            trail = [...trail, current];
            show(parent);
          }
          return;
        }
        const cameFrom = trail[trail.length - 1];
        if (cameFrom && cameFrom.parentElement === current) {
          trail = trail.slice(0, -1);
          show(cameFrom);
        } else if (current.firstElementChild) {
          show(current.firstElementChild);
        }
      };
      const pick = (el) => {
        const rect = el.getBoundingClientRect();
        // Elements cannot leave the page in the answer; the caller reads the element from here.
        globalThis.__t3PickedElement = el;
        finish({
          ...describe(el),
          selector: uniqueSelector(el),
          pageUrl: location.href,
          pageTitle: document.title || null,
          tagName: el.tagName.toLowerCase(),
          label: elementLabel(el, { maxClasses: 3 }),
          rect: { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
          viewport: { width: innerWidth, height: innerHeight },
          theme: themeOf(),
        });
      };
      // The highlight wins over the point, so a click after the arrows picks what they reached.
      const onClick = (event) => {
        swallow(event);
        if (event.button !== 0) return;
        const el = current ?? targetAt(event.clientX, event.clientY);
        if (el) pick(el);
      };
      // The page must not act on a press, so every half of a click stops here.
      const pressEvents = ["pointerdown", "pointerup", "mousedown", "mouseup", "dblclick", "auxclick", "contextmenu"];
      const listeners = [
        ["mousemove", onMove],
        ["keydown", onKey],
        ["keyup", onKeyUp],
        ["click", onClick],
        ["scroll", reposition],
        ...pressEvents.map((type) => [type, swallow]),
      ];
      const finish = (value) => {
        if (done) return;
        done = true;
        for (const [type, listener] of listeners) window.removeEventListener(type, listener, true);
        outline.remove();
        label.remove();
        if (globalThis.__t3ElementPick === handle) globalThis.__t3ElementPick = undefined;
        resolve(value);
      };
      const handle = { cancel: () => finish(null) };
      globalThis.__t3ElementPick = handle;
      for (const [type, listener] of listeners) window.addEventListener(type, listener, true);
      document.documentElement.append(outline, label);
    });
  };
`;

// Runs in an isolated world of a streamed tab's page, so page script can neither see nor break it.
export const ELEMENT_PICK_SCRIPT = `(() => {${ELEMENT_PICKER_SOURCE}
  return startElementPick();
})()`;

export const CANCEL_ELEMENT_PICK_SCRIPT = "globalThis.__t3ElementPick?.cancel()";
