/** Lightweight language normalization + lazy-loaded highlight.js facade. */

import { escapeHtml } from "../../core/sanitize";

export type HighlightResult = { html: string; id: string; label: string };

const ALIAS_MAP: Record<string, { id: string; label: string }> = {
  py: { id: "python", label: "python" },
  python: { id: "python", label: "python" },
  python3: { id: "python", label: "python" },
  ts: { id: "typescript", label: "typescript" },
  tsx: { id: "typescript", label: "tsx" },
  typescript: { id: "typescript", label: "typescript" },
  js: { id: "javascript", label: "javascript" },
  jsx: { id: "javascript", label: "jsx" },
  javascript: { id: "javascript", label: "javascript" },
  mjs: { id: "javascript", label: "javascript" },
  sh: { id: "bash", label: "bash" },
  zsh: { id: "bash", label: "zsh" },
  shell: { id: "bash", label: "shell" },
  bash: { id: "bash", label: "bash" },
  console: { id: "bash", label: "shell" },
  json: { id: "json", label: "json" },
  jsonc: { id: "json", label: "json" },
  sql: { id: "sql", label: "sql" },
  postgres: { id: "sql", label: "sql" },
  postgresql: { id: "sql", label: "sql" },
  yml: { id: "yaml", label: "yaml" },
  yaml: { id: "yaml", label: "yaml" },
  css: { id: "css", label: "css" },
  scss: { id: "css", label: "css" },
  html: { id: "xml", label: "html" },
  xml: { id: "xml", label: "xml" },
  svg: { id: "xml", label: "svg" },
  md: { id: "markdown", label: "markdown" },
  markdown: { id: "markdown", label: "markdown" },
  docker: { id: "dockerfile", label: "dockerfile" },
  dockerfile: { id: "dockerfile", label: "dockerfile" },
  diff: { id: "diff", label: "diff" },
  patch: { id: "diff", label: "diff" },
  go: { id: "go", label: "go" },
  golang: { id: "go", label: "go" },
  rs: { id: "rust", label: "rust" },
  rust: { id: "rust", label: "rust" },
  c: { id: "cpp", label: "c" },
  "c++": { id: "cpp", label: "cpp" },
  cpp: { id: "cpp", label: "cpp" },
  java: { id: "java", label: "java" },
  swift: { id: "swift", label: "swift" },
  txt: { id: "plaintext", label: "text" },
  text: { id: "plaintext", label: "text" },
  plain: { id: "plaintext", label: "text" },
  plaintext: { id: "plaintext", label: "text" },
};

type EngineFn = (code: string, id: string) => string | null;

let cachedEngine: EngineFn | null = null;
let enginePromise: Promise<EngineFn> | null = null;

function normalizeLanguage(raw?: string): { id: string; label: string } {
  const token = (raw || "").trim().toLowerCase().split(/[\s{]/)[0] || "";
  if (!token) return { id: "plaintext", label: "code" };
  return Object.hasOwn(ALIAS_MAP, token)
    ? ALIAS_MAP[token]
    : { id: "plaintext", label: token };
}

export function isHighlighterLoaded(): boolean {
  return cachedEngine !== null;
}

export function loadHighlightEngine(): Promise<EngineFn> {
  if (cachedEngine) return Promise.resolve(cachedEngine);
  if (!enginePromise) {
    enginePromise = import("./highlightEngine")
      .then((mod) => {
        cachedEngine = mod.highlightWithEngine;
        return cachedEngine;
      })
      .catch((err) => {
        enginePromise = null;
        throw err;
      });
  }
  return enginePromise;
}

export function highlightCode(code: string, rawLanguage?: string): HighlightResult {
  const { id, label } = normalizeLanguage(rawLanguage);
  if (!code) return { html: "", id, label };
  if (id === "plaintext" || !cachedEngine) {
    return { html: escapeHtml(code), id: cachedEngine ? "plaintext" : id, label };
  }
  const highlighted = cachedEngine(code, id);
  if (highlighted === null) {
    return { html: escapeHtml(code), id: "plaintext", label };
  }
  return { html: highlighted, id, label };
}

export async function highlightCodeAsync(
  code: string,
  rawLanguage?: string,
): Promise<HighlightResult> {
  const { id, label } = normalizeLanguage(rawLanguage);
  if (!code || id === "plaintext") {
    return { html: escapeHtml(code), id: "plaintext", label };
  }
  const engine = await loadHighlightEngine();
  const highlighted = engine(code, id);
  if (highlighted === null) {
    return { html: escapeHtml(code), id: "plaintext", label };
  }
  return { html: highlighted, id, label };
}
