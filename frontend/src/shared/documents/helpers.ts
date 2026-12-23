/** Pure display, classification, and formatting helpers for shared document UI. */

import type { DocumentPublic } from "../../types/chat";

export const DEFAULT_ALLOWED_DOCUMENT_EXTENSIONS = [
  ".pdf",
  ".docx",
  ".doc",
  ".pptx",
  ".xlsx",
  ".xls",
  ".txt",
  ".md",
];
export const SPREADSHEET_EXTENSIONS = [".xlsx", ".xls"];
export const IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".webp", ".gif"];

export type DocumentPreviewMode = "plain" | "markdown" | "document";

export type FrontmatterEntry = {
  key: string;
  value: string;
};

export type ParsedFrontmatter = {
  entries: FrontmatterEntry[];
  body: string;
};

export function getFileExtension(filename: string): string {
  const clean = filename.trim();
  const dot = clean.lastIndexOf(".");
  if (dot <= 0 || dot === clean.length - 1) return "";
  return clean.slice(dot).toLowerCase();
}

export function isImageDocument(
  doc: Partial<Pick<DocumentPublic, "kind" | "ext">>,
  allowedImageExtensions: string[] = IMAGE_EXTENSIONS,
): boolean {
  if (doc.kind === "image") return true;
  if (doc.kind === "document") return false;
  const raw = (doc.ext ?? "").trim().toLowerCase();
  if (!raw) return false;
  const ext = raw.startsWith(".") ? raw : `.${raw}`;
  return allowedImageExtensions.includes(ext);
}

export function isSpreadsheetDocument(
  doc: Partial<Pick<DocumentPublic, "kind" | "ext" | "original_filename">>,
): boolean {
  if (doc.kind === "image") return false;
  const raw = (doc.ext ?? "").trim().toLowerCase();
  const ext = raw
    ? raw.startsWith(".")
      ? raw
      : `.${raw}`
    : getFileExtension(doc.original_filename ?? "");
  return SPREADSHEET_EXTENSIONS.includes(ext);
}

export function formatDocFormatLabel(extOrName: string): string {
  const raw = extOrName.trim().toLowerCase();
  const ext = raw.startsWith(".") ? raw : getFileExtension(raw) || raw;
  const label = ext.replace(/^\./, "").toUpperCase();
  return label || "FILE";
}

export function formatFilesCountRu(count: number): string {
  const abs = Math.abs(Math.trunc(count));
  const mod100 = abs % 100;
  const mod10 = abs % 10;
  if (mod100 >= 11 && mod100 <= 14) return `${abs} файлов`;
  if (mod10 === 1) return `${abs} файл`;
  if (mod10 >= 2 && mod10 <= 4) return `${abs} файла`;
  return `${abs} файлов`;
}

export function resolveDocumentPreviewMode(extOrName: string): DocumentPreviewMode {
  const raw = extOrName.trim().toLowerCase();
  const ext = raw.startsWith(".") ? raw : getFileExtension(raw) || `.${raw}`;
  if (ext === ".txt") return "plain";
  if (ext === ".md" || ext === ".markdown") return "markdown";
  return "document";
}

export function parseMarkdownFrontmatter(source: string): ParsedFrontmatter {
  const normalized = (source || "").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) {
    return { entries: [], body: source };
  }
  const closeMatch = normalized.slice(4).match(/^([\s\S]*?)\n---(?:\n([\s\S]*)|$)/);
  if (!closeMatch) {
    return { entries: [], body: source };
  }
  const rawBlock = closeMatch[1];
  const rest = closeMatch[2] ?? "";
  const entries: FrontmatterEntry[] = [];

  for (const rawLine of rawBlock.split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const kv = line.match(/^([A-Za-zА-Яа-яЁё0-9_.-]+)[ \t]*:[ \t]*(.*)$/);
    if (!kv) {
      return { entries: [], body: source };
    }
    let value = kv[2].trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    entries.push({ key: kv[1], value });
  }

  if (entries.length === 0) {
    return { entries: [], body: source };
  }
  return { entries, body: rest };
}
