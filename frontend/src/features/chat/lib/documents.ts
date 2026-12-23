/** Pure validation, formatting, deduplication, and token-estimation helpers for chat documents. */

import { formatBytes } from "../../../core/format";
import type { DocumentPublic } from "../../../types/chat";
import type { PublicConfig } from "../../../types/system";

export const DEFAULT_UPLOAD_MAX_FILE_BYTES = 20 * 1024 * 1024;
export const DEFAULT_UPLOAD_MAX_FILES_PER_CHAT = 10;
export const DEFAULT_UPLOAD_ALLOWED_EXTENSIONS = [".pdf", ".docx", ".doc", ".txt", ".md"];
export const DEFAULT_DOCUMENT_CONTEXT_MAX_TOKENS = 24_000;

export type UploadLimits = {
  maxFileBytes: number;
  maxFilesPerChat: number;
  allowedExtensions: string[];
  maxContextTokens: number;
};

export function resolveUploadLimits(config: Partial<PublicConfig>): UploadLimits {
  const rawExts = config.upload_allowed_extensions;
  const allowedExtensions =
    Array.isArray(rawExts) && rawExts.length > 0
      ? rawExts.map((ext) => (ext.startsWith(".") ? ext.toLowerCase() : `.${ext.toLowerCase()}`))
      : DEFAULT_UPLOAD_ALLOWED_EXTENSIONS;
  return {
    maxFileBytes:
      config.upload_max_file_bytes && config.upload_max_file_bytes > 0
        ? config.upload_max_file_bytes
        : DEFAULT_UPLOAD_MAX_FILE_BYTES,
    maxFilesPerChat:
      config.upload_max_files_per_chat && config.upload_max_files_per_chat > 0
        ? config.upload_max_files_per_chat
        : DEFAULT_UPLOAD_MAX_FILES_PER_CHAT,
    allowedExtensions,
    maxContextTokens:
      config.document_context_max_tokens && config.document_context_max_tokens > 0
        ? config.document_context_max_tokens
        : DEFAULT_DOCUMENT_CONTEXT_MAX_TOKENS,
  };
}

export function getFileExtension(filename: string): string {
  const clean = filename.trim();
  const dot = clean.lastIndexOf(".");
  if (dot <= 0 || dot === clean.length - 1) return "";
  return clean.slice(dot).toLowerCase();
}

export function formatDocFormatLabel(extOrName: string): string {
  const raw = extOrName.trim().toLowerCase();
  const ext = raw.startsWith(".") ? raw : getFileExtension(raw) || raw;
  const label = ext.replace(/^\./, "").toUpperCase();
  return label || "FILE";
}

export function formatAllowedExtensionsLabel(extensions: string[]): string {
  return extensions.map((ext) => formatDocFormatLabel(ext)).join(", ");
}

export function validateUploadFile(
  file: { name: string; size: number },
  currentCount: number,
  limits: UploadLimits,
): string | null {
  if (currentCount >= limits.maxFilesPerChat) {
    return `Лимит файлов в чате (${limits.maxFilesPerChat})`;
  }
  const rawExt = getFileExtension(file.name);
  const ext = rawExt === ".markdown" ? ".md" : rawExt;
  if (!ext || !limits.allowedExtensions.includes(ext)) {
    const allowed = formatAllowedExtensionsLabel(limits.allowedExtensions);
    return `Неподдерживаемый формат «${file.name}». Разрешены: ${allowed}`;
  }
  if (file.size <= 0) {
    return `Файл «${file.name}» пустой`;
  }
  if (file.size > limits.maxFileBytes) {
    return `Файл «${file.name}» больше ${formatBytes(limits.maxFileBytes)}`;
  }
  return null;
}

/** Conservative mixed RU/EN char-to-token estimate for parsed documents. */
export function estimateTextTokensFromChars(charCount: number): number {
  if (!Number.isFinite(charCount) || charCount <= 0) return 0;
  return Math.max(1, Math.ceil(charCount / 3.2));
}

export function estimateDocTokens(
  doc: Pick<DocumentPublic, "char_count" | "token_estimate">,
): number {
  if (Number.isFinite(doc.token_estimate) && doc.token_estimate > 0) {
    return Math.ceil(doc.token_estimate);
  }
  return estimateTextTokensFromChars(doc.char_count);
}

export function sumDocumentTokens(
  docs: Array<Pick<DocumentPublic, "id" | "char_count" | "token_estimate">>,
  maxDocTokens?: number,
): number {
  const seen = new Set<string>();
  let total = 0;
  for (const doc of docs) {
    if (seen.has(doc.id)) continue;
    seen.add(doc.id);
    total += estimateDocTokens(doc);
  }
  if (maxDocTokens !== undefined && maxDocTokens > 0) {
    return Math.min(total, maxDocTokens);
  }
  return total;
}

export function mergeUniqueDocuments(...lists: DocumentPublic[][]): DocumentPublic[] {
  const byId = new Map<string, DocumentPublic>();
  for (const list of lists) {
    for (const doc of list) {
      byId.set(doc.id, doc);
    }
  }
  return Array.from(byId.values());
}

export type DocumentPreviewMode = "plain" | "markdown" | "document";

export function resolveDocumentPreviewMode(extOrName: string): DocumentPreviewMode {
  const raw = extOrName.trim().toLowerCase();
  const ext = raw.startsWith(".") ? raw : getFileExtension(raw) || `.${raw}`;
  if (ext === ".txt") return "plain";
  if (ext === ".md" || ext === ".markdown") return "markdown";
  return "document";
}

export type MarkdownFrontmatterEntry = {
  key: string;
  value: string;
};

export function parseMarkdownFrontmatter(source: string): {
  entries: MarkdownFrontmatterEntry[];
  body: string;
} {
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
  const entries: MarkdownFrontmatterEntry[] = [];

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
