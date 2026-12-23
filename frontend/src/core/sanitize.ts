/** Centralized HTML sanitizer (DOMPurify in browser). */

import DOMPurify from "dompurify";

const ALLOWED_TAGS = [
  "a",
  "b",
  "blockquote",
  "br",
  "code",
  "div",
  "em",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "hr",
  "i",
  "li",
  "mark",
  "ol",
  "p",
  "pre",
  "s",
  "span",
  "strong",
  "sub",
  "sup",
  "table",
  "tbody",
  "td",
  "th",
  "thead",
  "tr",
  "u",
  "ul",
];

const ALLOWED_ATTR = [
  "class",
  "colspan",
  "href",
  "rel",
  "rowspan",
  "scope",
  "target",
  "title",
];

const DOC_ALLOWED_TAGS = [...ALLOWED_TAGS, "figure", "figcaption", "img"];
const DOC_ALLOWED_ATTR = [...ALLOWED_ATTR, "src", "alt", "loading"];

const FORBID_TAGS = ["script", "iframe", "object", "embed", "form", "style", "link", "meta", "base"];

export function isSafeDocumentImageSrc(src: string | null | undefined): src is string {
  if (typeof src !== "string") return false;
  const trimmed = src.trim();
  if (!trimmed.startsWith("/api/documents/")) return false;
  if (trimmed.includes("\\") || trimmed.includes("..") || /[\u0000-\u001F\s]/.test(trimmed)) {
    return false;
  }
  const rest = trimmed.slice("/api/documents/".length);
  return rest.length > 0 && !rest.startsWith("/");
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function sanitizeHtml(dirty: string): string {
  if (!dirty) return "";
  return DOMPurify.sanitize(dirty, {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    FORBID_TAGS,
    ALLOW_DATA_ATTR: false,
    ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|tel):|[^a-z]|[a-z+.-]+(?:[^a-z+.-:]|$))/i,
  });
}

/** Strict sanitizer for document preview ONLY: permits same-origin /api/documents/ images. */
export function sanitizeDocumentHtml(dirty: string): string {
  if (!dirty) return "";
  const container = DOMPurify.sanitize(dirty, {
    ALLOWED_TAGS: DOC_ALLOWED_TAGS,
    ALLOWED_ATTR: DOC_ALLOWED_ATTR,
    FORBID_TAGS,
    ALLOW_DATA_ATTR: false,
    ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|tel):|\/api\/documents\/)/i,
    RETURN_DOM: true,
  });
  if (!container) return "";
  const images = container.querySelectorAll("img");
  for (const img of images) {
    const src = img.getAttribute("src");
    if (!isSafeDocumentImageSrc(src)) {
      img.remove();
    } else {
      img.setAttribute("src", src.trim());
      img.setAttribute("loading", "lazy");
    }
  }
  return container.innerHTML;
}
