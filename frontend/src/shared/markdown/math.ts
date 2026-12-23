/** Zero-dependency semantic LaTeX/OMML math formatter (no inline style attributes). */

import { escapeHtml } from "../../core/sanitize";

const SYMBOLS: Record<string, string> = {
  alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ε", varepsilon: "ε",
  zeta: "ζ", eta: "η", theta: "θ", vartheta: "ϑ", iota: "ι", kappa: "κ",
  lambda: "λ", mu: "μ", nu: "ν", xi: "ξ", omicron: "ο", pi: "π", varpi: "ϖ",
  rho: "ρ", varrho: "ϱ", sigma: "σ", varsigma: "ς", tau: "τ", upsilon: "υ",
  phi: "φ", varphi: "φ", chi: "χ", psi: "ψ", omega: "ω",
  Alpha: "Α", Beta: "Β", Gamma: "Γ", Delta: "Δ", Epsilon: "Ε", Zeta: "Ζ",
  Eta: "Η", Theta: "Θ", Iota: "Ι", Kappa: "Κ", Lambda: "Λ", Mu: "Μ",
  Nu: "Ν", Xi: "Ξ", Omicron: "Ο", Pi: "Π", Rho: "Ρ", Sigma: "Σ",
  Tau: "Τ", Upsilon: "Υ", Phi: "Φ", Chi: "Χ", Psi: "Ψ", Omega: "Ω",
  le: "≤", leq: "≤", ge: "≥", geq: "≥", ne: "≠", neq: "≠", approx: "≈",
  equiv: "≡", sim: "∼", simeq: "≃", propto: "∝", pm: "±", mp: "∓",
  times: "×", cdot: "·", div: "÷", to: "→", rightarrow: "→", leftarrow: "←",
  leftrightarrow: "↔", Rightarrow: "⇒", Leftarrow: "⇐", Leftrightarrow: "⇔",
  mapsto: "↦", infty: "∞", partial: "∂", nabla: "∇", forall: "∀", exists: "∃",
  in: "∈", notin: "∉", ni: "∋", subset: "⊂", supset: "⊃", subseteq: "⊆",
  supseteq: "⊇", cup: "∪", cap: "∩", setminus: "∖", emptyset: "∅", varnothing: "∅",
  land: "∧", lor: "∨", neg: "¬", perp: "⊥", parallel: "∥", angle: "∠",
  degree: "°", circ: "∘", ldots: "…", cdots: "⋯", dots: "…", vdots: "⋮",
  ddots: "⋱", prime: "′", langle: "⟨", rangle: "⟩", lfloor: "⌊", rfloor: "⌋",
  lceil: "⌈", rceil: "⌉", ell: "ℓ", hbar: "ℏ", Re: "ℜ", Im: "ℑ", aleph: "ℵ",
  quad: "\u2003", qquad: "\u2003\u2003",
};

const BIG_OPS: Record<string, string> = {
  sum: "∑", prod: "∏", coprod: "∐", int: "∫", iint: "∬", iiint: "∭",
  oint: "∮", bigcup: "⋃", bigcap: "⋂", lim: "lim",
};

const FUNC_NAMES = new Set([
  "sin", "cos", "tan", "cot", "sec", "csc", "arcsin", "arccos", "arctan",
  "sinh", "cosh", "tanh", "log", "ln", "lg", "exp", "min", "max", "sup",
  "inf", "det", "dim", "ker", "deg", "gcd", "mod", "arg",
]);

const TEXT_COMMANDS: Record<string, string> = {
  text: "doc-math-text",
  textrm: "doc-math-text",
  mathrm: "doc-math-text",
  operatorname: "doc-math-func",
  mathbf: "doc-math-bold",
  textbf: "doc-math-bold",
  mathit: "doc-math-italic",
  textit: "doc-math-italic",
};

const ACCENT_COMMANDS: Record<string, { cls: string; mark: string }> = {
  hat: { cls: "is-hat", mark: "^" },
  tilde: { cls: "is-tilde", mark: "~" },
  dot: { cls: "is-dot", mark: "˙" },
  vec: { cls: "is-vec", mark: "→" },
};

const MATRIX_ENVS = new Set(["matrix", "pmatrix", "bmatrix", "vmatrix", "Vmatrix", "Bmatrix", "cases"]);
const MAX_DEPTH = 16;

type ParserState = { src: string; pos: number; display: boolean };

function skipSpaces(s: ParserState): void {
  while (s.pos < s.src.length && /\s/.test(s.src[s.pos])) s.pos += 1;
}

function readBalanced(s: ParserState, open: string, close: string): string {
  if (s.src[s.pos] !== open) return "";
  s.pos += 1;
  const start = s.pos;
  let depth = 1;
  while (s.pos < s.src.length && depth > 0) {
    const ch = s.src[s.pos];
    if (ch === "\\") {
      s.pos += 2;
      continue;
    }
    if (ch === open) depth += 1;
    else if (ch === close) depth -= 1;
    if (depth > 0) s.pos += 1;
  }
  const content = s.src.slice(start, s.pos);
  if (s.src[s.pos] === close) s.pos += 1;
  return content;
}

function readGroupOrAtom(s: ParserState, depth: number): string {
  skipSpaces(s);
  if (s.pos >= s.src.length) return "";
  if (depth > MAX_DEPTH) {
    if (s.src[s.pos] === "{") return escapeHtml(readBalanced(s, "{", "}"));
    return escapeHtml(s.src[s.pos++]);
  }
  if (s.src[s.pos] === "{") {
    return parseTex(readBalanced(s, "{", "}"), s.display, depth + 1);
  }
  if (s.src[s.pos] === "\\") {
    return readCommand(s, depth + 1);
  }
  const ch = s.src[s.pos++];
  return formatChar(ch);
}

function formatChar(ch: string): string {
  if (/[A-Za-z]/.test(ch)) return `<span class="doc-math-var">${ch}</span>`;
  return escapeHtml(ch);
}

function splitMatrixParts(body: string, sep: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let braceDepth = 0;
  let i = 0;
  while (i < body.length) {
    if (body[i] === "\\" && sep === "\\\\" && body[i + 1] === "\\" && braceDepth === 0) {
      parts.push(body.slice(start, i));
      i += 2;
      start = i;
      continue;
    }
    if (body[i] === "\\") {
      i += 2;
      continue;
    }
    if (body[i] === "{") braceDepth += 1;
    else if (body[i] === "}") braceDepth = Math.max(0, braceDepth - 1);
    else if (body[i] === sep && braceDepth === 0) {
      parts.push(body.slice(start, i));
      start = i + 1;
    }
    i += 1;
  }
  parts.push(body.slice(start));
  return parts;
}

function renderMatrix(env: string, body: string, display: boolean, depth: number): string {
  const rows = splitMatrixParts(body.trim(), "\\\\")
    .filter((r, idx, arr) => r.trim() !== "" || idx < arr.length - 1)
    .map((row) => {
      const cells = splitMatrixParts(row, "&")
        .map((cell) => `<span class="doc-math-matrix-cell">${parseTex(cell.trim(), display, depth + 1)}</span>`)
        .join("");
      return `<span class="doc-math-matrix-row">${cells}</span>`;
    })
    .join("");
  return `<span class="doc-math-matrix is-${env}"><span class="doc-math-matrix-grid">${rows}</span></span>`;
}

function readBigOp(opSym: string, name: string, s: ParserState, depth: number): string {
  let sub = "";
  let sup = "";
  for (let i = 0; i < 2; i += 1) {
    skipSpaces(s);
    if (s.src[s.pos] === "_" && !sub) {
      s.pos += 1;
      sub = readGroupOrAtom(s, depth + 1);
    } else if (s.src[s.pos] === "^" && !sup) {
      s.pos += 1;
      sup = readGroupOrAtom(s, depth + 1);
    } else {
      break;
    }
  }
  const symCls = name === "lim" ? "doc-math-op-sym is-word" : "doc-math-op-sym";
  if (!sub && !sup) {
    return `<span class="${symCls}">${escapeHtml(opSym)}</span>`;
  }
  const supHtml = sup ? `<span class="doc-math-op-sup">${sup}</span>` : "";
  const subHtml = sub ? `<span class="doc-math-op-sub">${sub}</span>` : "";
  if (!s.display) {
    return `<span class="doc-math-op is-inline"><span class="${symCls}">${escapeHtml(opSym)}</span><span class="doc-math-op-limits">${supHtml}${subHtml}</span></span>`;
  }
  return `<span class="doc-math-op is-display">${supHtml}<span class="${symCls}">${escapeHtml(opSym)}</span>${subHtml}</span>`;
}

function readCommand(s: ParserState, depth: number): string {
  s.pos += 1; // skip backslash
  if (s.pos >= s.src.length) return "\\";

  const next = s.src[s.pos];
  if (!/[A-Za-z]/.test(next)) {
    s.pos += 1;
    if (next === "," || next === ";" || next === ":") return "\u2009";
    if (next === "!") return "";
    if (next === "\\") return " ";
    return escapeHtml(next);
  }

  const start = s.pos;
  while (s.pos < s.src.length && /[A-Za-z]/.test(s.src[s.pos])) s.pos += 1;
  const cmd = s.src.slice(start, s.pos);
  if (depth > MAX_DEPTH) return escapeHtml(`\\${cmd}`);

  if (cmd === "frac" || cmd === "dfrac" || cmd === "tfrac") {
    const num = readGroupOrAtom(s, depth + 1);
    const den = readGroupOrAtom(s, depth + 1);
    return `<span class="doc-math-frac"><span class="doc-math-num">${num}</span><span class="doc-math-den">${den}</span></span>`;
  }
  if (cmd === "sqrt") {
    skipSpaces(s);
    const index = s.src[s.pos] === "[" ? parseTex(readBalanced(s, "[", "]"), s.display, depth + 1) : "";
    const radicand = readGroupOrAtom(s, depth + 1);
    const rootHtml = index ? `<sup class="doc-math-root">${index}</sup>` : "";
    return `<span class="doc-math-sqrt">${rootHtml}<span class="doc-math-rad">√</span><span class="doc-math-radicand">${radicand}</span></span>`;
  }
  if (cmd === "overline" || cmd === "bar") {
    const base = readGroupOrAtom(s, depth + 1);
    return `<span class="doc-math-overline">${base}</span>`;
  }
  if (Object.hasOwn(ACCENT_COMMANDS, cmd)) {
    const { cls, mark } = ACCENT_COMMANDS[cmd];
    const base = readGroupOrAtom(s, depth + 1);
    return `<span class="doc-math-accent ${cls}"><span class="doc-math-accent-mark">${mark}</span>${base}</span>`;
  }
  if (Object.hasOwn(TEXT_COMMANDS, cmd)) {
    skipSpaces(s);
    const body =
      s.src[s.pos] === "{"
        ? escapeHtml(readBalanced(s, "{", "}"))
        : readGroupOrAtom(s, depth + 1);
    return `<span class="${TEXT_COMMANDS[cmd]}">${body}</span>`;
  }
  if (cmd === "left" || cmd === "right") {
    skipSpaces(s);
    if (s.src[s.pos] === ".") {
      s.pos += 1;
      return "";
    }
    if (s.src[s.pos] === "\\") return readCommand(s, depth + 1);
    return s.pos < s.src.length ? escapeHtml(s.src[s.pos++]) : "";
  }
  if (cmd === "begin") {
    skipSpaces(s);
    const env = readBalanced(s, "{", "}").trim();
    const endMarker = `\\end{${env}}`;
    const endIdx = s.src.indexOf(endMarker, s.pos);
    if (endIdx >= 0 && MATRIX_ENVS.has(env)) {
      const body = s.src.slice(s.pos, endIdx);
      s.pos = endIdx + endMarker.length;
      return renderMatrix(env, body, s.display, depth + 1);
    }
    return escapeHtml(`\\begin{${env}}`);
  }
  if (Object.hasOwn(BIG_OPS, cmd)) {
    return readBigOp(BIG_OPS[cmd], cmd, s, depth);
  }
  if (FUNC_NAMES.has(cmd)) {
    return `<span class="doc-math-func">${escapeHtml(cmd)}</span>`;
  }
  if (Object.hasOwn(SYMBOLS, cmd)) {
    return escapeHtml(SYMBOLS[cmd]);
  }
  return escapeHtml(`\\${cmd}`);
}

function parseTex(src: string, display: boolean, depth = 0): string {
  if (depth > MAX_DEPTH) return escapeHtml(src);
  const s: ParserState = { src, pos: 0, display };
  let out = "";

  while (s.pos < s.src.length) {
    const ch = s.src[s.pos];
    if (ch === "\\") {
      out += readCommand(s, depth);
    } else if (ch === "{") {
      out += parseTex(readBalanced(s, "{", "}"), display, depth + 1);
    } else if (ch === "^") {
      s.pos += 1;
      out += `<sup>${readGroupOrAtom(s, depth + 1)}</sup>`;
    } else if (ch === "_") {
      s.pos += 1;
      out += `<sub>${readGroupOrAtom(s, depth + 1)}</sub>`;
    } else if (ch === "}") {
      s.pos += 1;
    } else {
      out += formatChar(ch);
      s.pos += 1;
    }
  }
  return out;
}

export function renderMathExpression(latex: string, display: boolean): string {
  const trimmed = latex.trim();
  if (!trimmed) return "";
  const body = parseTex(trimmed, display, 0);
  if (display) {
    return `<div class="doc-math-block">${body}</div>`;
  }
  return `<span class="doc-math-inline">${body}</span>`;
}

/** Match inline `$...$` while strictly ignoring currency like `$100 and $200` or `($50) and ($20)`. */
export function matchInlineMath(src: string): { raw: string; text: string } | null {
  if (!src.startsWith("$") || src.startsWith("$$")) return null;
  if (src.length < 3 || /\s/.test(src[1])) return null;

  let parenDepth = 0;
  for (let i = 1; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === "\\") {
      i += 1;
      continue;
    }
    if (ch === "\n" && src[i + 1] === "\n") return null;
    if (ch === "(") parenDepth += 1;
    else if (ch === ")") {
      parenDepth -= 1;
      if (parenDepth < 0) return null;
    } else if (ch === "$") {
      if (i === 1 || /\s/.test(src[i - 1])) return null;
      if (parenDepth !== 0) return null;
      const after = src[i + 1];
      if (after && /\d/.test(after)) return null;
      const text = src.slice(1, i);
      // Reject prose-like fragments starting with a price digit followed by plain words.
      if (/^\d/.test(text) && /\s+[A-Za-zА-Яа-яЁё]{2,}\b/.test(text) && !/[\\=^_+*/]/.test(text)) {
        return null;
      }
      return { raw: src.slice(0, i + 1), text };
    }
  }
  return null;
}
