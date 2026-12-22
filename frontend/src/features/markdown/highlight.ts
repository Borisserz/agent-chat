/** Lightweight synchronous syntax highlighting via highlight.js core. */

import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import cpp from "highlight.js/lib/languages/cpp";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import dockerfile from "highlight.js/lib/languages/dockerfile";
import go from "highlight.js/lib/languages/go";
import java from "highlight.js/lib/languages/java";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import markdown from "highlight.js/lib/languages/markdown";
import plaintext from "highlight.js/lib/languages/plaintext";
import python from "highlight.js/lib/languages/python";
import rust from "highlight.js/lib/languages/rust";
import sql from "highlight.js/lib/languages/sql";
import swift from "highlight.js/lib/languages/swift";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";

hljs.registerLanguage("bash", bash);
hljs.registerLanguage("cpp", cpp);
hljs.registerLanguage("css", css);
hljs.registerLanguage("diff", diff);
hljs.registerLanguage("dockerfile", dockerfile);
hljs.registerLanguage("go", go);
hljs.registerLanguage("java", java);
hljs.registerLanguage("javascript", javascript);
hljs.registerLanguage("json", json);
hljs.registerLanguage("markdown", markdown);
hljs.registerLanguage("plaintext", plaintext);
hljs.registerLanguage("python", python);
hljs.registerLanguage("rust", rust);
hljs.registerLanguage("sql", sql);
hljs.registerLanguage("swift", swift);
hljs.registerLanguage("typescript", typescript);
hljs.registerLanguage("xml", xml);
hljs.registerLanguage("yaml", yaml);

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

function escapePlain(code: string): string {
  return code
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function normalizeLanguage(raw?: string): { id: string; label: string } {
  const token = (raw || "").trim().toLowerCase().split(/[\s{]/)[0] || "";
  if (!token) return { id: "plaintext", label: "code" };
  return Object.hasOwn(ALIAS_MAP, token)
    ? ALIAS_MAP[token]
    : { id: "plaintext", label: token };
}

export function highlightCode(
  code: string,
  rawLanguage?: string,
): { html: string; id: string; label: string } {
  const { id, label } = normalizeLanguage(rawLanguage);
  if (!code) return { html: "", id, label };
  if (id === "plaintext" || !hljs.getLanguage(id)) {
    return { html: escapePlain(code), id: "plaintext", label };
  }
  try {
    const result = hljs.highlight(code, { language: id, ignoreIllegals: true });
    return { html: result.value, id, label };
  } catch {
    return { html: escapePlain(code), id: "plaintext", label };
  }
}
