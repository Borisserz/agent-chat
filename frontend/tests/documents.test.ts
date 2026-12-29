import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { apiUpload } from "../src/api/client.ts";
import { documentApi } from "../src/api/documents.ts";
import { ApiError } from "../src/core/errors.ts";
import { formatBytes } from "../src/core/format.ts";
import { isSafeDocumentImageSrc } from "../src/core/sanitize.ts";
import {
  buildContextEstimate,
  estimateChatContext,
} from "../src/features/chat/lib/contextEstimate.ts";
import {
  DEFAULT_UPLOAD_ALLOWED_EXTENSIONS,
  estimateDocTokens,
  estimateTextTokensFromChars,
  getActiveVisionImageIds,
  getAllAllowedUploadExtensions,
  isImageDocument,
  isImageFile,
  mergeUniqueDocuments,
  normalizeClipboardImageFile,
  parseMarkdownFrontmatter,
  resolveDocumentPreviewMode,
  resolveUploadLimits,
  summarizeDocumentContext,
  sumDocumentTokens,
  validateUploadFile,
} from "../src/features/chat/lib/documents.ts";
import {
  DEFAULT_ALLOWED_DOCUMENT_EXTENSIONS,
  formatDocFormatLabel,
  formatFilesCountRu,
  IMAGE_EXTENSIONS,
  isImageDocument as sharedIsImageDocument,
  isSpreadsheetDocument,
  parseMarkdownFrontmatter as sharedParseMarkdownFrontmatter,
  resolveDocumentPreviewMode as sharedResolveDocumentPreviewMode,
  SPREADSHEET_EXTENSIONS,
} from "../src/shared/documents/helpers.ts";
import { parseMarkdownBlocks } from "../src/shared/markdown/parser.ts";
import type { DocumentPublic } from "../src/types/chat.ts";

const FRONTEND_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function makeDoc(overrides: Partial<DocumentPublic> = {}): DocumentPublic {
  return {
    id: "doc-1",
    chat_id: "chat-1",
    message_seq: null,
    original_filename: "report.pdf",
    ext: ".pdf",
    mime_type: "application/pdf",
    size_bytes: 12_345,
    status: "ready",
    char_count: 3_200,
    token_estimate: 1_000,
    page_count: 4,
    image_count: 1,
    warnings: [],
    created_at: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

describe("core/format & documents validation", () => {
  it("formats byte sizes in Russian units cleanly", () => {
    assert.equal(formatBytes(0), "0 Б");
    assert.equal(formatBytes(512), "512 Б");
    assert.equal(formatBytes(1536), "1,5 КБ");
    assert.equal(formatBytes(20 * 1024), "20 КБ");
    assert.equal(formatBytes(2.5 * 1024 * 1024), "2,5 МБ");
    assert.equal(formatBytes(12 * 1024 * 1024), "12 МБ");
  });

  it("validates file extension, empty files, max size, and per-chat limit", () => {
    const limits = resolveUploadLimits({
      upload_max_file_bytes: 10 * 1024 * 1024,
      upload_max_files_per_chat: 2,
      upload_allowed_extensions: [".pdf", ".docx", ".md"],
    });

    assert.equal(validateUploadFile({ name: "notes.md", size: 200 }, 0, limits), null);
    assert.equal(validateUploadFile({ name: "notes.markdown", size: 200 }, 0, limits), null);
    assert.equal(validateUploadFile({ name: "REPORT.PDF", size: 500 }, 1, limits), null);
    assert.match(
      validateUploadFile({ name: "notes.md", size: 200 }, 2, limits) ?? "",
      /Лимит файлов/,
    );
    assert.match(
      validateUploadFile({ name: "macro.docm", size: 200 }, 0, limits) ?? "",
      /макросами/,
    );
    assert.match(
      validateUploadFile({ name: "empty.pdf", size: 0 }, 0, limits) ?? "",
      /пустой/,
    );
    assert.match(
      validateUploadFile({ name: "huge.pdf", size: 11 * 1024 * 1024 }, 0, limits) ?? "",
      /больше 10 МБ/,
    );
  });

  it("validates image extensions and separate image byte limit, rejecting svg", () => {
    const limits = resolveUploadLimits({
      upload_max_file_bytes: 20 * 1024 * 1024,
      upload_max_image_bytes: 10 * 1024 * 1024,
      upload_allowed_extensions: [".pdf", ".md"],
      upload_allowed_image_extensions: [".png", ".jpg", ".jpeg", ".webp", ".gif"],
    });

    assert.equal(validateUploadFile({ name: "photo.png", size: 1024 }, 0, limits), null);
    assert.equal(validateUploadFile({ name: "PHOTO.JPG", size: 2048 }, 0, limits), null);
    assert.equal(validateUploadFile({ name: "shot.webp", size: 4096 }, 0, limits), null);
    assert.equal(validateUploadFile({ name: "anim.gif", size: 512 }, 0, limits), null);
    assert.match(
      validateUploadFile({ name: "huge.png", size: 11 * 1024 * 1024 }, 0, limits) ?? "",
      /Изображение превышает лимит 10 МБ/,
    );
    assert.match(
      validateUploadFile({ name: "vector.svg", size: 512 }, 0, limits) ?? "",
      /Формат не поддерживается/,
    );
    assert.deepEqual(getAllAllowedUploadExtensions(limits), [
      ".pdf",
      ".md",
      ".png",
      ".jpg",
      ".jpeg",
      ".webp",
      ".gif",
    ]);
  });

  it("detects image documents/files and normalizes generic clipboard image filenames", () => {
    assert.equal(isImageDocument({ kind: "image", ext: ".png" }), true);
    assert.equal(isImageDocument({ kind: "document", ext: ".pdf" }), false);
    assert.equal(isImageDocument({ ext: ".webp" }), true);
    assert.equal(isImageDocument({ ext: ".docx" }), false);

    assert.equal(isImageFile({ name: "diagram.png", type: "image/png" }), true);
    assert.equal(isImageFile({ name: "blob", type: "image/jpeg" }), true);
    assert.equal(isImageFile({ name: "vector.svg", type: "image/svg+xml" }), false);
    assert.equal(isImageFile({ name: "report.pdf", type: "application/pdf" }), false);

    const fixedNow = new Date(2026, 11, 23, 9, 5, 7);
    const genericPng = new File([new Uint8Array([1, 2, 3])], "image.png", { type: "image/png" });
    const normalizedPng = normalizeClipboardImageFile(genericPng, fixedNow);
    assert.equal(normalizedPng.name, "image-09-05-07.png");
    assert.equal(normalizedPng.type, "image/png");

    const blobJpg = new File([new Uint8Array([1, 2, 3])], "blob", { type: "image/jpeg" });
    const normalizedBlob = normalizeClipboardImageFile(blobJpg, fixedNow);
    assert.equal(normalizedBlob.name, "image-09-05-07.jpg");
    assert.equal(normalizedBlob.type, "image/jpeg");

    const emptyName = new File([new Uint8Array([1])], "", { type: "image/webp" });
    assert.equal(normalizeClipboardImageFile(emptyName, fixedNow).name, "image-09-05-07.webp");

    const namedFile = new File([new Uint8Array([1])], "architecture.png", { type: "image/png" });
    assert.equal(normalizeClipboardImageFile(namedFile, fixedNow), namedFile);
  });
});

describe("document token estimation & ContextEstimate integration", () => {
  it("estimates tokens from char_count when token_estimate is absent and deduplicates by id", () => {
    assert.equal(estimateTextTokensFromChars(0), 0);
    assert.equal(estimateTextTokensFromChars(3200), 1000);
    assert.equal(estimateDocTokens({ char_count: 1600, token_estimate: 0 }), 500);
    assert.equal(estimateDocTokens({ char_count: 1600, token_estimate: 720 }), 720);

    const d1 = makeDoc({ id: "a", token_estimate: 600, char_count: 1800 });
    const d1Dup = makeDoc({ id: "a", token_estimate: 600, char_count: 1800 });
    const d2 = makeDoc({ id: "b", token_estimate: 0, char_count: 3200 });

    assert.equal(sumDocumentTokens([d1, d1Dup, d2]), 1600);
    assert.equal(sumDocumentTokens([d1, d2], 1200), 1200);
    assert.deepEqual(
      mergeUniqueDocuments([d1], [d1Dup, d2]).map((d) => d.id),
      ["a", "b"],
    );
  });

  it("caps image tokens to the active vision window while summing all text documents", () => {
    const textDoc = makeDoc({
      id: "doc-1",
      kind: "document",
      ext: ".pdf",
      token_estimate: 500,
      image_count: 0,
    });
    const imgs = [1, 2, 3, 4, 5].map((i) =>
      makeDoc({
        id: `img-${i}`,
        kind: "image",
        ext: ".png",
        mime_type: "image/png",
        message_seq: i - 1,
        token_estimate: 1000,
        created_at: `2026-01-0${i}T00:00:00Z`,
      }),
    );

    const activeIds = getActiveVisionImageIds([textDoc, ...imgs], 4);
    assert.deepEqual([...activeIds].sort(), ["img-2", "img-3", "img-4", "img-5"]);
    assert.equal(sumDocumentTokens([textDoc, ...imgs], undefined, 4), 4500);

    // Unsent pending image (message_seq: null) ranks as newest inside the vision window.
    const pendingImg = makeDoc({
      id: "img-pending",
      kind: "image",
      ext: ".webp",
      mime_type: "image/webp",
      message_seq: null,
      token_estimate: 1000,
      created_at: "2026-01-01T00:00:00Z",
    });
    const withPending = getActiveVisionImageIds([pendingImg, ...imgs], 4);
    assert.deepEqual([...withPending].sort(), ["img-3", "img-4", "img-5", "img-pending"]);
  });

  it("accounts for doc.image_count on non-image documents when computing vision slots", () => {
    const imgOld = makeDoc({
      id: "img-old",
      kind: "image",
      ext: ".png",
      mime_type: "image/png",
      message_seq: 0,
      token_estimate: 1000,
      image_count: 0,
      created_at: "2026-01-01T00:00:00Z",
    });
    const imgMid = makeDoc({
      id: "img-mid",
      kind: "image",
      ext: ".png",
      mime_type: "image/png",
      message_seq: 1,
      token_estimate: 1000,
      image_count: 0,
      created_at: "2026-01-02T00:00:00Z",
    });
    const scannedPdf = makeDoc({
      id: "pdf-scan",
      kind: "document",
      ext: ".pdf",
      mime_type: "application/pdf",
      message_seq: 2,
      token_estimate: 12000,
      image_count: 3,
      created_at: "2026-01-03T00:00:00Z",
    });

    // pdf-scan occupies 3 of 4 slots without draining imageBudget with its text tokens.
    const summary = summarizeDocumentContext([imgOld, imgMid, scannedPdf], 20_000, 4);
    assert.deepEqual([...summary.activeVisionIds].sort(), ["img-mid", "pdf-scan"]);
    assert.equal(summary.activeVisionImageCount, 4);
    assert.equal(summary.totalVisionImageCount, 5);
    assert.equal(summary.rawTotal, 13_000);

    // PPTX with 6 rendered slides fills all 4 vision slots by itself.
    const bigDeck = makeDoc({
      id: "deck-pptx",
      kind: "document",
      ext: ".pptx",
      message_seq: 3,
      token_estimate: 800,
      image_count: 6,
      created_at: "2026-01-04T00:00:00Z",
    });
    const deckSummary = summarizeDocumentContext([imgOld, bigDeck], 20_000, 4);
    assert.deepEqual([...deckSummary.activeVisionIds], ["deck-pptx"]);
    assert.equal(deckSummary.activeVisionImageCount, 4);
    assert.equal(deckSummary.totalVisionImageCount, 7);
    assert.equal(deckSummary.rawTotal, 800);
  });

  it("combines chat tokens and document tokens in buildContextEstimate cleanly", () => {
    const empty = estimateChatContext([], 40_000);
    assert.equal(empty.documentTokens, 0);
    assert.equal(empty.chatTokens, 0);

    const withDocs = buildContextEstimate(4_000, 40_000, 24_000);
    assert.equal(withDocs.chatTokens, 4_000);
    assert.equal(withDocs.documentTokens, 24_000);
    assert.equal(withDocs.tokens, 28_000);
    assert.equal(withDocs.percent, 70);
    assert.equal(withDocs.tone, "mid");
  });
});

describe("apiUpload & documentApi", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("uploads FormData without manual Content-Type, includes credentials, and maps error_code", async () => {
    let seenInit: RequestInit | undefined;
    let seenUrl = "";
    const uploadedDoc = makeDoc({ id: "u-1" });

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seenUrl = String(input);
      seenInit = init;
      return new Response(JSON.stringify(uploadedDoc), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    const fd = new FormData();
    fd.append("file", new Blob(["hello"], { type: "text/plain" }), "hello.txt");
    const result = await apiUpload<DocumentPublic>("/api/chats/c1/documents", fd);

    assert.equal(seenUrl, "/api/chats/c1/documents");
    assert.equal(seenInit?.method, "POST");
    assert.equal(seenInit?.credentials, "include");
    assert.equal(seenInit?.body, fd);
    assert.equal(seenInit?.headers, undefined);
    assert.equal(result.id, "u-1");

    assert.equal(documentApi.downloadUrl("doc 1/a"), "/api/documents/doc%201%2Fa/download");
    assert.equal(documentApi.previewUrl("doc 1/a"), "/api/documents/doc%201%2Fa/preview?size=thumb");
    assert.equal(
      documentApi.previewUrl("doc 1/a", "full"),
      "/api/documents/doc%201%2Fa/preview?size=full",
    );

    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ detail: "PDF зашифрован паролем", error_code: "pdf_encrypted" }),
        { status: 422, headers: { "Content-Type": "application/json" } },
      )) as typeof fetch;

    await assert.rejects(
      () => apiUpload("/api/chats/c1/documents", fd),
      (err: unknown) =>
        err instanceof ApiError &&
        err.status === 422 &&
        err.detail === "PDF зашифрован паролем" &&
        err.errorCode === "pdf_encrypted",
    );
  });
});

describe("document preview image sanitization", () => {
  it("allows only clean same-origin /api/documents/{uuid}/images/{name} paths", () => {
    const docId = "11111111-1111-4111-8111-111111111111";
    const otherId = "22222222-2222-4222-8222-222222222222";

    assert.equal(isSafeDocumentImageSrc(`/api/documents/${docId}/images/img-1.png`), true);
    assert.equal(isSafeDocumentImageSrc(`  /api/documents/${docId.toUpperCase()}/images/1.png  `), true);
    assert.equal(isSafeDocumentImageSrc(`/api/documents/${docId}/images/fig_1.webp`, docId), true);
    assert.equal(isSafeDocumentImageSrc(`/api/documents/${docId}/images/fig_1.webp`, docId.toUpperCase()), true);
    assert.equal(isSafeDocumentImageSrc(`/api/documents/${otherId}/images/fig_1.webp`, docId), false);
    assert.equal(isSafeDocumentImageSrc(`/api/documents/${docId}/images/fig_1.webp`, ""), false);

    assert.equal(isSafeDocumentImageSrc("/api/documents/abc-123/images/img-1"), false);
    assert.equal(isSafeDocumentImageSrc(`/api/documents/${docId}/download`), false);
    assert.equal(isSafeDocumentImageSrc(`/api/documents/${docId}/preview?size=full`), false);
    assert.equal(isSafeDocumentImageSrc(`/api/documents/${docId}/images/fig.png?x=1`), false);
    assert.equal(isSafeDocumentImageSrc(`/api/documents/${docId}/images/fig.png#top`), false);
    assert.equal(isSafeDocumentImageSrc(`/api/documents/${docId}/images/%2e%2e/secret`), false);
    assert.equal(isSafeDocumentImageSrc(`/api/documents/${docId}/images/a..b.png`), false);
    assert.equal(isSafeDocumentImageSrc(`/api/documents/${docId}/images/sub/file.png`), false);
    assert.equal(isSafeDocumentImageSrc("https://evil.com/x.png"), false);
    assert.equal(isSafeDocumentImageSrc("http://evil.com/x.png"), false);
    assert.equal(isSafeDocumentImageSrc("//evil.com/x.png"), false);
    assert.equal(isSafeDocumentImageSrc("javascript:alert(1)"), false);
    assert.equal(isSafeDocumentImageSrc("data:image/svg+xml,<svg/>"), false);
    assert.equal(isSafeDocumentImageSrc("/api/documents/../secret"), false);
    assert.equal(isSafeDocumentImageSrc("/api/documents/"), false);
    assert.equal(isSafeDocumentImageSrc("/api/documents/a\\b"), false);
  });

  it("renders safe document images only when allowDocumentImages is true and pins documentId", () => {
    const docId = "11111111-1111-4111-8111-111111111111";
    const otherId = "22222222-2222-4222-8222-222222222222";
    const md = [
      `![Схема](/api/documents/${docId}/images/fig-1.png)`,
      `![Чужое](/api/documents/${otherId}/images/fig-2.png)`,
      "![Внешнее](https://evil.com/x.png)",
      "![JS](javascript:alert(1))",
    ].join("\n\n");

    const chatBlocks = parseMarkdownBlocks(md);
    const chatHtml = chatBlocks.map((b) => (b.kind === "html" ? b.html : "")).join("\n");
    assert.equal(chatHtml.includes("<img"), false);

    const docBlocks = parseMarkdownBlocks(md, { allowDocumentImages: true, documentId: docId });
    const docHtml = docBlocks.map((b) => (b.kind === "html" ? b.html : "")).join("\n");
    assert.equal(
      docHtml.includes(`<img class="md-doc-img" src="/api/documents/${docId}/images/fig-1.png"`),
      true,
    );
    assert.equal(docHtml.includes("<p class=\"src-p\"><figure"), false);
    assert.equal(docHtml.includes(otherId), false);
    assert.equal(docHtml.includes("https://evil.com/x.png"), false);
    assert.equal(docHtml.includes("javascript:"), false);
  });

  it("allows safe sup/sub/br/b/i tags only in document mode and escapes script tags", () => {
    const md = "E = mc<sup>2</sup><br>H<sub>2</sub>O <b><i>IDEF</i></b><b>0</b><script>alert(1)</script>";

    const chatBlocks = parseMarkdownBlocks(md);
    const chatHtml = chatBlocks.map((b) => (b.kind === "html" ? b.html : "")).join("\n");
    assert.equal(chatHtml.includes("<sup>"), false);
    assert.equal(chatHtml.includes("<br>"), false);
    assert.equal(chatHtml.includes("<b>"), false);
    assert.equal(chatHtml.includes("<i>"), false);
    assert.equal(chatHtml.includes("<script>"), false);
    assert.equal(chatHtml.includes("&lt;sup&gt;2&lt;/sup&gt;"), true);

    const docBlocks = parseMarkdownBlocks(md, { allowDocumentImages: true });
    const docHtml = docBlocks.map((b) => (b.kind === "html" ? b.html : "")).join("\n");
    assert.equal(docHtml.includes("<sup>2</sup>"), true);
    assert.equal(docHtml.includes("<sub>2</sub>"), true);
    assert.equal(docHtml.includes("<br>"), true);
    assert.equal(docHtml.includes("<b><i>IDEF</i></b><b>0</b>"), true);
    assert.equal(docHtml.includes("<script>"), false);
    assert.equal(docHtml.includes("&lt;script&gt;"), true);
  });

  it("never allows inline style attributes and preserves aria-label/aria-hidden in sanitize.ts", () => {
    const source = readFileSync(resolve(FRONTEND_ROOT, "src/core/sanitize.ts"), "utf8");
    const allowedAttrMatch = source.match(/const ALLOWED_ATTR\s*=\s*\[([\s\S]*?)\];/);
    assert.ok(allowedAttrMatch, "ALLOWED_ATTR must exist in core/sanitize.ts");
    assert.equal(/"aria-label"/.test(allowedAttrMatch[1]), true);
    assert.equal(/"aria-hidden"/.test(allowedAttrMatch[1]), true);
    const docAttrMatch = source.match(/const DOC_ALLOWED_ATTR\s*=\s*\[([\s\S]*?)\];/);
    assert.ok(docAttrMatch, "DOC_ALLOWED_ATTR must exist in core/sanitize.ts");
    assert.equal(/"style"/.test(allowedAttrMatch[1]), false, "ALLOWED_ATTR must not allow style");
    assert.equal(/"style"/.test(docAttrMatch[1]), false, "DOC_ALLOWED_ATTR must not allow style");
  });
});

describe("document preview modes and frontmatter", () => {
  it("resolves preview mode by file extension or filename", () => {
    assert.equal(resolveDocumentPreviewMode(".txt"), "plain");
    assert.equal(resolveDocumentPreviewMode("notes.TXT"), "plain");
    assert.equal(resolveDocumentPreviewMode(".md"), "markdown");
    assert.equal(resolveDocumentPreviewMode("README.markdown"), "markdown");
    assert.equal(resolveDocumentPreviewMode(".pdf"), "document");
    assert.equal(resolveDocumentPreviewMode("spec.docx"), "document");
    assert.equal(resolveDocumentPreviewMode(".doc"), "document");
    assert.equal(resolveDocumentPreviewMode(".pptx"), "document");
    assert.equal(resolveDocumentPreviewMode(".xlsx"), "document");
    assert.equal(resolveDocumentPreviewMode(".xls"), "document");
  });

  it("supports xlsx/xls fallback extensions, rejects macro spreadsheets, and detects spreadsheets", () => {
    assert.deepEqual(SPREADSHEET_EXTENSIONS, [".xlsx", ".xls"]);
    assert.equal(DEFAULT_UPLOAD_ALLOWED_EXTENSIONS, DEFAULT_ALLOWED_DOCUMENT_EXTENSIONS);
    assert.equal(DEFAULT_ALLOWED_DOCUMENT_EXTENSIONS.includes(".pptx"), true);
    assert.equal(DEFAULT_ALLOWED_DOCUMENT_EXTENSIONS.includes(".xlsx"), true);
    assert.equal(DEFAULT_ALLOWED_DOCUMENT_EXTENSIONS.includes(".xls"), true);

    const limits = resolveUploadLimits({});
    assert.equal(validateUploadFile({ name: "deck.pptx", size: 2048 }, 0, limits), null);
    assert.equal(validateUploadFile({ name: "report.xlsx", size: 2048 }, 0, limits), null);
    assert.equal(validateUploadFile({ name: "LEGACY.XLS", size: 2048 }, 0, limits), null);
    assert.match(
      validateUploadFile({ name: "macro.xlsm", size: 2048 }, 0, limits) ?? "",
      /макросами/,
    );
    assert.match(
      validateUploadFile({ name: "binary.xlsb", size: 2048 }, 0, limits) ?? "",
      /макросами/,
    );
    for (const macroDeck of ["deck.pptm", "show.ppsm", "tpl.potm", "addin.ppam"]) {
      const err = validateUploadFile({ name: macroDeck, size: 2048 }, 0, limits) ?? "";
      assert.match(err, /макросами/);
      assert.match(err, /\.pptm/);
    }

    assert.equal(isSpreadsheetDocument({ ext: ".xlsx" }), true);
    assert.equal(isSpreadsheetDocument({ original_filename: "budget.XLS" }), true);
    assert.equal(isSpreadsheetDocument({ ext: ".pdf" }), false);
    assert.equal(isSpreadsheetDocument({ ext: ".xlsm" }), false);
    assert.equal(isSpreadsheetDocument({ kind: "image", ext: ".xlsx" }), false);

    const dialogSource = readFileSync(
      resolve(FRONTEND_ROOT, "src/shared/documents/DocumentPreviewDialog.tsx"),
      "utf8",
    );
    assert.match(dialogSource, /isSpreadsheet\s*\?\s*" is-spreadsheet"\s*:\s*""/);
    assert.match(dialogSource, /const isWide = isImage \|\| isSpreadsheet;/);
  });

  it("extracts valid YAML frontmatter and leaves normal horizontal rules untouched", () => {
    const withFm = '---\ntitle: "Отчёт Q1"\nauthor: Борис\n# comment\nversion: 2\n---\n\n# Заголовок';
    const parsed = parseMarkdownFrontmatter(withFm);
    assert.deepEqual(parsed.entries, [
      { key: "title", value: "Отчёт Q1" },
      { key: "author", value: "Борис" },
      { key: "version", value: "2" },
    ]);
    assert.equal(parsed.body, "\n# Заголовок");

    const plainHr = "Введение\n\n---\n\nПродолжение";
    assert.deepEqual(parseMarkdownFrontmatter(plainHr), { entries: [], body: plainHr });

    const notKv = "---\njust plain text\n---\nBody";
    assert.deepEqual(parseMarkdownFrontmatter(notKv), { entries: [], body: notKv });
  });

  it("re-exports pure helpers consistently from shared/documents/helpers and formats Russian file counts", () => {
    assert.deepEqual(IMAGE_EXTENSIONS, [".png", ".jpg", ".jpeg", ".webp", ".gif"]);
    assert.equal(isImageDocument, sharedIsImageDocument);
    assert.equal(resolveDocumentPreviewMode, sharedResolveDocumentPreviewMode);
    assert.equal(parseMarkdownFrontmatter, sharedParseMarkdownFrontmatter);
    assert.equal(formatDocFormatLabel("report.PDF"), "PDF");

    assert.equal(formatFilesCountRu(0), "0 файлов");
    assert.equal(formatFilesCountRu(1), "1 файл");
    assert.equal(formatFilesCountRu(2), "2 файла");
    assert.equal(formatFilesCountRu(4), "4 файла");
    assert.equal(formatFilesCountRu(5), "5 файлов");
    assert.equal(formatFilesCountRu(11), "11 файлов");
    assert.equal(formatFilesCountRu(14), "14 файлов");
    assert.equal(formatFilesCountRu(21), "21 файл");
    assert.equal(formatFilesCountRu(23), "23 файла");
    assert.equal(formatFilesCountRu(25), "25 файлов");
  });
});

describe("shared DocumentPreviewDialog & nested modal guardrails", () => {
  it("supports optional read-only onDelete and guards nested Escape/Tab via LIFO modal stack", () => {
    const dialogSource = readFileSync(
      resolve(FRONTEND_ROOT, "src/shared/documents/DocumentPreviewDialog.tsx"),
      "utf8",
    );
    assert.match(dialogSource, /onDelete\?:\s*\(doc:\s*DocumentPublic\)\s*=>\s*Promise<boolean>/);
    assert.match(dialogSource, /\{onDelete\s*&&\s*!shown\.deleted_at\s*\?\s*\(/);

    const modalSource = readFileSync(
      resolve(FRONTEND_ROOT, "src/shared/hooks/useModalDialog.ts"),
      "utf8",
    );
    assert.match(modalSource, /openModalStack\[openModalStack\.length - 1\]\s*!==\s*modalId/);
    assert.match(modalSource, /shouldTrap:\s*isTopModal/);
    assert.match(modalSource, /if\s*\(event\.repeat\)\s*return;/);
    assert.match(modalSource, /event\.stopPropagation\(\);/);

    const transcriptSource = readFileSync(
      resolve(FRONTEND_ROOT, "src/features/admin/ArchiveTranscript.tsx"),
      "utf8",
    );
    assert.equal(/\bonDelete=/.test(transcriptSource), false, "Admin preview must stay read-only");
  });

  it("portals ModalDialog and ToastBar to document.body and orders --z-preview above --z-admin", () => {
    const modalDialogSource = readFileSync(
      resolve(FRONTEND_ROOT, "src/shared/ui/ModalDialog.tsx"),
      "utf8",
    );
    assert.match(modalDialogSource, /createPortal\(dialog,\s*document\.body\)/);

    const toastBarSource = readFileSync(
      resolve(FRONTEND_ROOT, "src/shared/ui/ToastBar.tsx"),
      "utf8",
    );
    assert.match(toastBarSource, /createPortal\(toastNode,\s*document\.body\)/);

    const tokensCss = readFileSync(resolve(FRONTEND_ROOT, "src/styles/tokens.css"), "utf8");
    const zDialog = Number(tokensCss.match(/--z-dialog:\s*(\d+)/)?.[1]);
    const zAdmin = Number(tokensCss.match(/--z-admin:\s*(\d+)/)?.[1]);
    const zPreview = Number(tokensCss.match(/--z-preview:\s*(\d+)/)?.[1]);
    const zConfirm = Number(tokensCss.match(/--z-confirm:\s*(\d+)/)?.[1]);
    const zToast = Number(tokensCss.match(/--z-toast:\s*(\d+)/)?.[1]);
    assert.ok(zDialog < zAdmin && zAdmin < zPreview && zPreview < zConfirm && zConfirm < zToast);

    const previewCss = readFileSync(resolve(FRONTEND_ROOT, "src/styles/document-preview.css"), "utf8");
    assert.match(previewCss, /\.doc-preview-dialog\s*\{\s*z-index:\s*var\(--z-preview\);/);
  });
});
