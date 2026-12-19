const ALLOWED_TAGS = new Set([
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "p",
  "br",
  "hr",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "s",
  "blockquote",
  "pre",
  "code",
  "ul",
  "ol",
  "li",
  "a",
  "img",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
  "div",
  "span",
]);

const VOID_TAGS = new Set(["br", "hr", "img"]);

export interface SafeHtmlNode {
  type: "text" | "element";
  text?: string;
  tag?: string;
  attrs?: Record<string, string>;
  children?: SafeHtmlNode[];
}

export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) && code > 0 && code < 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code < 0x10ffff ? String.fromCodePoint(code) : "";
    });
}

function isSafeUrl(url: string, allowRelative = true): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (allowRelative && (trimmed.startsWith("/") || trimmed.startsWith("#"))) {
    return !trimmed.startsWith("//");
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:" || parsed.protocol === "mailto:";
  } catch {
    return false;
  }
}

function sanitizeAttributes(tag: string, rawAttrs: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = attrRegex.exec(rawAttrs)) !== null) {
    const key = m[1].toLowerCase();
    const val = decodeHtmlEntities(m[2] ?? m[3] ?? m[4] ?? "").trim();
    if (key.startsWith("on")) continue; // Block all JS event handlers (onclick, onerror, onload...)

    if (key === "class" && /^[a-zA-Z0-9_\-\s:]+$/.test(val)) {
      attrs.className = val;
    } else if (tag === "a" && key === "href" && isSafeUrl(val, true)) {
      attrs.href = val;
    } else if (tag === "a" && key === "target" && (val === "_blank" || val === "_self")) {
      attrs.target = val;
    } else if (tag === "a" && key === "rel") {
      attrs.rel = "noopener noreferrer";
    } else if (tag === "a" && key === "title") {
      attrs.title = val;
    } else if (tag === "img" && key === "src" && isSafeUrl(val, true)) {
      attrs.src = val;
    } else if (tag === "img" && key === "alt") {
      attrs.alt = val;
    }
  }
  if (tag === "a" && attrs.target === "_blank") {
    attrs.rel = "noopener noreferrer";
  }
  return attrs;
}

export function sanitizeHtml(dirtyHtml: string): string {
  if (!dirtyHtml) return "";
  // Strip executable/dangerous blocks completely including inner content
  const withoutDangerousBlocks = String(dirtyHtml)
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<\s*(script|style|iframe|object|embed|svg|math|form|textarea|select|option|button|input)\b[\s\S]*?<\s*\/\s*\1\s*>/gi, "")
    .replace(/<\s*(script|style|iframe|object|embed|svg|meta|base|link|input)\b[^>]*\/?>/gi, "");

  return withoutDangerousBlocks.replace(/<\/?([a-zA-Z0-9-]+)([^>]*)>/g, (full, rawTag, rawAttrs) => {
    const tag = String(rawTag).toLowerCase();
    if (!ALLOWED_TAGS.has(tag)) return "";
    if (full.startsWith("</")) {
      return VOID_TAGS.has(tag) ? "" : `</${tag}>`;
    }
    const safeAttrs = sanitizeAttributes(tag, rawAttrs || "");
    const serialized = Object.entries(safeAttrs)
      .map(([k, v]) => {
        const htmlAttr = k === "className" ? "class" : k;
        const escaped = v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
        return `${htmlAttr}="${escaped}"`;
      })
      .join(" ");
    const closeSuffix = VOID_TAGS.has(tag) ? " />" : ">";
    return `<${tag}${serialized ? " " + serialized : ""}${closeSuffix}`;
  });
}

export function parseSafeHtml(dirtyHtml: string): SafeHtmlNode[] {
  const clean = sanitizeHtml(dirtyHtml);
  const root: SafeHtmlNode = { type: "element", tag: "root", children: [] };
  const stack: SafeHtmlNode[] = [root];
  const tokenRegex = /(<\/?[a-zA-Z0-9-]+(?:\s+[^>]*)?\s*\/?>)|([^<]+)/g;
  let m: RegExpExecArray | null;

  while ((m = tokenRegex.exec(clean)) !== null) {
    const tagToken = m[1];
    const textToken = m[2];
    const current = stack[stack.length - 1];

    if (textToken !== undefined) {
      const decoded = decodeHtmlEntities(textToken);
      if (decoded) {
        current.children!.push({ type: "text", text: decoded });
      }
      continue;
    }

    if (tagToken.startsWith("</")) {
      const tag = tagToken.slice(2, -1).trim().toLowerCase();
      // Pop back to matching open tag if present on stack
      for (let idx = stack.length - 1; idx >= 1; idx--) {
        if (stack[idx].tag === tag) {
          stack.length = idx;
          break;
        }
      }
      continue;
    }

    const match = /^<([a-zA-Z0-9-]+)([\s\S]*?)(\/?)>$/.exec(tagToken);
    if (!match) continue;
    const tag = match[1].toLowerCase();
    if (!ALLOWED_TAGS.has(tag)) continue;

    const attrs = sanitizeAttributes(tag, match[2] || "");
    const el: SafeHtmlNode = { type: "element", tag, attrs, children: [] };
    current.children!.push(el);
    if (!VOID_TAGS.has(tag) && match[3] !== "/") {
      stack.push(el);
    }
  }

  return root.children || [];
}
