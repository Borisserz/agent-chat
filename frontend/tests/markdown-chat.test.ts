import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseMarkdownBlocks } from "../src/shared/markdown/parser.ts";

function joinHtml(blocks: ReturnType<typeof parseMarkdownBlocks>): string {
  return blocks.map((b) => (b.kind === "html" ? b.html : "")).join("\n");
}

describe("chat markdown: math & GitHub callouts", () => {
  it("renders inline and display LaTeX math in regular chat mode without inline styles", () => {
    const md = [
      "Формула Эйнштейна: $E = mc^2$, вектор $\\vec{v}$ и предел $\\lim_{x \\to 0} \\frac{\\sin x}{x} = 1$.",
      "",
      "$$",
      "\\sum_{i=1}^{n} i^2 = \\frac{n(n+1)(2n+1)}{6}",
      "$$",
      "",
      "Однострочный блок:",
      "",
      "$$\\alpha + \\beta = \\gamma$$",
    ].join("\n");

    const blocks = parseMarkdownBlocks(md);
    const html = joinHtml(blocks);

    assert.ok(html.includes('<span class="doc-math-inline">'));
    assert.ok(html.includes("<sup>2</sup>"));
    assert.ok(html.includes("doc-math-accent is-vec"));
    assert.ok(html.includes('<div class="doc-math-block">'));
    assert.ok(html.includes("∑"));
    assert.ok(html.includes("doc-math-frac"));
    assert.ok(html.includes("α") && html.includes("β") && html.includes("γ"));
    assert.ok(!html.includes("style="));

    // Raw LaTeX is captured on display math blocks only for safe React copy button rendering.
    assert.ok(blocks[0].kind === "html" && blocks[0].mathLatex === undefined);
    assert.ok(
      blocks[1].kind === "html" &&
        blocks[1].mathLatex === "\\sum_{i=1}^{n} i^2 = \\frac{n(n+1)(2n+1)}{6}",
    );
    assert.ok(blocks[2].kind === "html" && blocks[2].mathLatex === undefined);
    assert.ok(blocks[3].kind === "html" && blocks[3].mathLatex === "\\alpha + \\beta = \\gamma");
  });

  it("keeps code blocks and inline code untouched when they contain math delimiters", () => {
    const md = [
      "Inline `$E = mc^2$` stays code.",
      "",
      "```latex",
      "$$\\frac{a}{b}$$",
      "```",
    ].join("\n");

    const blocks = parseMarkdownBlocks(md);
    assert.equal(blocks.length, 2);
    assert.ok(blocks[0].kind === "html");
    assert.ok(blocks[0].html.includes('<code class="md-inline-code">$E = mc^2$</code>'));
    assert.ok(!blocks[0].html.includes("doc-math-inline"));
    assert.deepEqual(blocks[1], {
      kind: "code",
      key: "c0",
      language: "latex",
      code: "$$\\frac{a}{b}$$",
      incomplete: false,
    });
  });

  it("never misparses currency amounts as inline math (static and streaming)", () => {
    const cases = [
      "Цена $100",
      "От $100 до $200 в месяц",
      "($50) and ($20)",
      "Диапазон $100-$200 и $50/$100",
      "Бюджет $100 + $200 = $300",
      "Цена $100, а формула $x^2 + 1$",
    ];

    for (const streaming of [false, true]) {
      for (const sample of cases) {
        const html = joinHtml(parseMarkdownBlocks(sample, { streaming }));
        if (sample.includes("$x^2 + 1$")) {
          assert.ok(html.includes("$100"), `currency dropped (streaming=${streaming}): ${html}`);
          assert.ok(html.includes("doc-math-inline"), `math missed (streaming=${streaming}): ${html}`);
        } else {
          assert.ok(
            !html.includes("doc-math-inline"),
            `currency misparsed as math (streaming=${streaming}) for "${sample}": ${html}`,
          );
        }
      }
    }
  });

  it("does not prematurely close unclosed inline $ while streaming", () => {
    const partialPrice = joinHtml(parseMarkdownBlocks("Итого $100", { streaming: true }));
    assert.ok(partialPrice.includes("$100"));
    assert.ok(!partialPrice.includes("doc-math-inline"));

    const partialFormula = joinHtml(
      parseMarkdownBlocks("Энергия $E = mc^2", { streaming: true }),
    );
    assert.ok(!partialFormula.includes("doc-math-inline"));
    assert.ok(partialFormula.includes("$E = mc^2"));

    const closedFormula = joinHtml(
      parseMarkdownBlocks("Энергия $E = mc^2$", { streaming: true }),
    );
    assert.ok(closedFormula.includes("doc-math-inline"));
    assert.ok(closedFormula.includes("<sup>2</sup>"));
  });

  it("stabilizes unclosed multi-line and single-line display math $$ blocks while streaming", () => {
    // Lone opening $ or $$ on a new line does not flicker raw delimiters.
    const loneDollar = joinHtml(parseMarkdownBlocks("Вступление\n$", { streaming: true }));
    assert.ok(loneDollar.includes("Вступление"));
    assert.ok(!loneDollar.includes("$"));

    const loneFence = joinHtml(parseMarkdownBlocks("Вступление\n\n$$", { streaming: true }));
    assert.ok(loneFence.includes("Вступление"));
    assert.ok(!loneFence.includes("$$"));

    // Multi-line unclosed $$ renders smoothly as a display math block, even with pipes/stars.
    const multiOpen = parseMarkdownBlocks("Вывод:\n\n$$\n|x| = \\sqrt{x^2}\n", {
      streaming: true,
    });
    const multiHtml = joinHtml(multiOpen);
    assert.ok(multiHtml.includes("Вывод:"));
    assert.ok(multiHtml.includes('<div class="doc-math-block">'));
    assert.ok(multiHtml.includes("doc-math-sqrt"));
    assert.ok(multiHtml.includes("|"));
    assert.ok(!multiHtml.includes("$$"));

    // Partial closing `$` on the final line does not leak a stray `$` into the formula.
    const partialClose = joinHtml(
      parseMarkdownBlocks("$$\n\\frac{a}{b}\n$", { streaming: true }),
    );
    assert.ok(partialClose.includes('<div class="doc-math-block">'));
    assert.ok(partialClose.includes("doc-math-frac"));
    assert.ok(!partialClose.includes("$"));

    // Unclosed single-line `$$expr` and partial closing `$$expr$` stabilize cleanly.
    const singleOpen = joinHtml(parseMarkdownBlocks("$$E = mc^2", { streaming: true }));
    assert.ok(singleOpen.includes('<div class="doc-math-block">'));
    assert.ok(singleOpen.includes("<sup>2</sup>"));
    assert.ok(!singleOpen.includes("$"));

    const singleHalfClose = joinHtml(parseMarkdownBlocks("$$E = mc^2$", { streaming: true }));
    assert.ok(singleHalfClose.includes('<div class="doc-math-block">'));
    assert.ok(!singleHalfClose.includes("$"));

    // Completed display math followed by streaming prose keeps both stable.
    const afterClosed = joinHtml(
      parseMarkdownBlocks("$$\n\\alpha + \\beta\n$$\n\nИтог **важен", { streaming: true }),
    );
    assert.ok(afterClosed.includes('<div class="doc-math-block">'));
    assert.ok(afterClosed.includes("α"));
    assert.ok(afterClosed.includes("<strong>важен</strong>"));

    // Closed display math followed by a second unclosed display math block.
    const secondOpen = joinHtml(
      parseMarkdownBlocks("$$\\frac{a}{b}$$\n\n$$\n\\sqrt{x}", { streaming: true }),
    );
    assert.equal((secondOpen.match(/doc-math-block/g) || []).length, 2);
    assert.ok(secondOpen.includes("doc-math-frac"));
    assert.ok(secondOpen.includes("doc-math-sqrt"));

    // Display math immediately following a paragraph line (no blank line) stabilizes cleanly.
    const tightMath = joinHtml(
      parseMarkdownBlocks("Формула:\n$$\n\\frac{a}{b}", { streaming: true }),
    );
    assert.ok(tightMath.includes("Формула:"));
    assert.ok(tightMath.includes('<div class="doc-math-block">'));
    assert.ok(tightMath.includes("doc-math-frac"));

    // Closed same-line `$$...$$` followed by prose on the same line must never swallow later prose.
    const inlineClosedWithProse = joinHtml(
      parseMarkdownBlocks("$$x^2$$ is positive\n\nСледующий абзац **текст", { streaming: true }),
    );
    assert.ok(inlineClosedWithProse.includes("is positive"));
    assert.ok(inlineClosedWithProse.includes("<strong>текст</strong>"));
    assert.ok(!inlineClosedWithProse.includes('<div class="doc-math-block">'));

    // Even when LaTeX ends with `\\` right before `$$`, trailing prose is not swallowed.
    const escapedBackslashBeforeClose = joinHtml(
      parseMarkdownBlocks("$$a \\\\$$ и обычный текст\n\nЕщё строка", { streaming: true }),
    );
    assert.ok(escapedBackslashBeforeClose.includes("обычный текст"));
    assert.ok(escapedBackslashBeforeClose.includes("Ещё строка"));
    assert.ok(!escapedBackslashBeforeClose.includes('<div class="doc-math-block">'));
  });

  it("renders all five GitHub callout variants in chat mode while keeping document-only features scoped", () => {
    const md = [
      "> [!NOTE]",
      "> Базовая заметка с $x^2$",
      "",
      "> [!TIP] Быстрый совет",
      "> Используй горячие клавиши",
      "",
      "> [!IMPORTANT]",
      "> Критичный контекст",
      "",
      "> [!WARNING] Осторожно",
      "> Проверь параметры",
      "",
      "> [!CAUTION]",
      "> Необратимое действие",
      "",
      "<!-- page:2 -->",
      "",
      "![pic](/api/documents/11111111-1111-1111-1111-111111111111/images/fig1.png)",
    ].join("\n");

    const blocks = parseMarkdownBlocks(md);
    const html = joinHtml(blocks);

    assert.ok(html.includes('<div class="doc-callout is-note">'));
    assert.ok(html.includes("Примечание"));
    assert.ok(html.includes("doc-math-inline"));
    assert.ok(html.includes('<div class="doc-callout is-tip">'));
    assert.ok(html.includes("Быстрый совет"));
    assert.ok(html.includes("Важно"));
    assert.ok(html.includes('<div class="doc-callout is-warn">'));
    assert.ok(html.includes('<div class="doc-callout is-danger">'));
    assert.ok(html.includes("Осторожно"));

    // Callouts still expose clean copyText for hover copy button.
    const noteBlock = blocks[0];
    assert.ok(noteBlock.kind === "html" && noteBlock.copyText?.includes("Базовая заметка"));

    // Document-only page markers and document images remain disabled in chat mode.
    assert.ok(!html.includes("doc-page-break"));
    assert.ok(!html.includes("<figure"));
    assert.ok(!html.includes("<img"));
  });
});
