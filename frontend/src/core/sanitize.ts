/** Centralized HTML sanitizer (DOMPurify in browser). */

import DOMPurify from "dompurify";
import { FEATURES } from "./config";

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
  "aria-hidden",
  "aria-label",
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
const DOC_IMAGE_PATH_RE = /^\/api\/documents\/([0-9a-f-]{36})\/images\/[A-Za-z0-9._-]+$/i;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function extractDocumentImagePath(
  src: string | null | undefined,
  documentId?: string,
): string | null {
  if (typeof src !== "string") return null;
  const trimmed = src.trim();
  const base = FEATURES.apiBaseUrl;
  let relative = trimmed;
  if (base && trimmed.startsWith(`${base}/api/documents/`)) {
    relative = trimmed.slice(base.length);
  }
  if (!relative.startsWith("/api/documents/")) return null;
  if (relative.includes("\\") || relative.includes("..") || /[\u0000-\u001F\s]/.test(relative)) {
    return null;
  }
  const match = relative.match(DOC_IMAGE_PATH_RE);
  if (!match) return null;
  if (documentId !== undefined) {
    const expected = documentId.trim().toLowerCase();
    if (!expected || match[1].toLowerCase() !== expected) return null;
  }
  return relative;
}

export function isSafeDocumentImageSrc(
  src: string | null | undefined,
  documentId?: string,
): src is string {
  return extractDocumentImagePath(src, documentId) !== null;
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

function buildDocumentUriRegexp(): RegExp {
  const basePrefix = FEATURES.apiBaseUrl
    ? `|${escapeRegExp(FEATURES.apiBaseUrl)}\\/api\\/documents\\/`
    : "";
  return new RegExp(`^(?:(?:https?|mailto|tel):|\\/api\\/documents\\/${basePrefix})`, "i");
}

/** Strict sanitizer for document preview ONLY: permits safe /api/documents/{uuid}/images/{name} images. */
export function sanitizeDocumentHtml(dirty: string, documentId?: string): string {
  if (!dirty) return "";
  const container = DOMPurify.sanitize(dirty, {
    ALLOWED_TAGS: DOC_ALLOWED_TAGS,
    ALLOWED_ATTR: DOC_ALLOWED_ATTR,
    FORBID_TAGS,
    ALLOW_DATA_ATTR: false,
    ALLOWED_URI_REGEXP: buildDocumentUriRegexp(),
    RETURN_DOM: true,
  });
  if (!container) return "";
  const images = container.querySelectorAll("img");
  for (const img of images) {
    const src = img.getAttribute("src");
    const rel = extractDocumentImagePath(src, documentId);
    if (!rel) {
      img.remove();
    } else {
      const resolvedSrc = FEATURES.apiBaseUrl ? `${FEATURES.apiBaseUrl}${rel}` : rel;
      img.setAttribute("src", resolvedSrc);
      img.setAttribute("loading", "lazy");
    }
  }
  return container.innerHTML;
}
