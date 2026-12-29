import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  highlightCode,
  highlightCodeAsync,
  loadHighlightEngine,
} from "../src/shared/markdown/highlight.ts";
import { matchInlineMath, renderMathExpression } from "../src/shared/markdown/math.ts";
import {
  htmlToPlainText,
  parseMarkdownBlocks,
  tableDataToTsv,
} from "../src/shared/markdown/parser.ts";
import {
  nextTableSort,
  parseNumericCell,
  sortTableRows,
} from "../src/shared/markdown/tableSort.ts";

describe("shared/markdown/parser", () => {
  it("parses h1-h6 headings mapped to h2-h6", () => {
    const blocks = parseMarkdownBlocks(
      "# H1\n## H2\n### H3\n#### H4\n##### H5\n###### H6",
    );
    assert.equal(blocks.length, 6);
    assert.ok(blocks.every((b) => b.kind === "html"));
    const htmls = blocks.map((b) => (b.kind === "html" ? b.html : ""));
    assert.equal(htmls[0], '<h2 class="src-h">H1</h2>');
    assert.equal(htmls[1], '<h3 class="src-h">H2</h3>');
    assert.equal(htmls[2], '<h4 class="src-h">H3</h4>');
    assert.equal(htmls[3], '<h5 class="src-h">H4</h5>');
    assert.equal(htmls[4], '<h6 class="src-h">H5</h6>');
    assert.equal(htmls[5], '<h6 class="src-h">H6</h6>');
  });

  it("parses tables, blockquotes, and lists", () => {
    const md = [
      "| Col A | Col B |",
      "| --- | --- |",
      "| 1 | 2 |",
      "",
      "> цитата",
      "",
      "- пункт 1",
      "- пункт 2",
      "",
      "1. шаг 1",
      "2. шаг 2",
    ].join("\n");
    const blocks = parseMarkdownBlocks(md);
    assert.equal(blocks.length, 4);
    assert.ok(blocks[0].kind === "html" && blocks[0].html.includes("msg-table"));
    assert.ok(blocks[1].kind === "html" && blocks[1].html.includes("md-quote"));
    assert.ok(blocks[2].kind === "html" && blocks[2].html.includes("src-ul"));
    assert.ok(blocks[3].kind === "html" && blocks[3].html.includes("src-ol"));
  });

  it("stabilizes incomplete tables, headings, and bold text while streaming", () => {
    const incompleteTable = parseMarkdownBlocks("Текст\n\n| A | B", { streaming: true });
    assert.equal(incompleteTable.length, 1);
    assert.ok(incompleteTable[0].kind === "html" && incompleteTable[0].html.includes("Текст"));

    const danglingHeading = parseMarkdownBlocks("Начало\n##### ", { streaming: true });
    assert.equal(danglingHeading.length, 1);
    assert.ok(danglingHeading[0].kind === "html" && !danglingHeading[0].html.includes("#"));

    const openBold = parseMarkdownBlocks("Привет **мир", { streaming: true });
    assert.equal(openBold.length, 1);
    assert.ok(
      openBold[0].kind === "html" && openBold[0].html.includes("<strong>мир</strong>"),
    );
  });

  it("handles pipes inside inline code and escaped pipes in tables", () => {
    const md = [
      "| Expr | Meaning |",
      "| --- | --- |",
      "| `a | b` | union \\| pipe |",
    ].join("\n");
    const blocks = parseMarkdownBlocks(md);
    assert.equal(blocks.length, 1);
    assert.ok(blocks[0].kind === "html");
    const html = blocks[0].html;
    const tdCount = (html.match(/<td>/g) || []).length;
    assert.equal(tdCount, 2);
    assert.ok(html.includes('<code class="md-inline-code">a | b</code>'));
    assert.ok(html.includes("union | pipe"));
  });

  it("stabilizes unclosed inline code, links, strikethrough, and partial fences while streaming", () => {
    const openCode = parseMarkdownBlocks("Запусти `npm run", { streaming: true });
    assert.equal(openCode.length, 1);
    assert.ok(
      openCode[0].kind === "html" &&
        openCode[0].html.includes('<code class="md-inline-code">npm run</code>'),
    );

    const openLink = parseMarkdownBlocks("Смотри [доку](https://example.com/pa", {
      streaming: true,
    });
    assert.equal(openLink.length, 1);
    assert.ok(
      openLink[0].kind === "html" &&
        openLink[0].html.includes("доку") &&
        !openLink[0].html.includes("https://"),
    );

    const partialFence = parseMarkdownBlocks("Текст\n``", { streaming: true });
    assert.equal(partialFence.length, 1);
    assert.ok(partialFence[0].kind === "html" && !partialFence[0].html.includes("`"));

    const openStrike = parseMarkdownBlocks("Было ~~старо", { streaming: true });
    assert.equal(openStrike.length, 1);
    assert.ok(openStrike[0].kind === "html" && openStrike[0].html.includes("<s>старо</s>"));

    const multiLineTick = parseMarkdownBlocks("text `line1\nline2", { streaming: true });
    assert.equal(multiLineTick.length, 1);
    assert.ok(multiLineTick[0].kind === "html" && !multiLineTick[0].html.endsWith("`</p>"));
  });

  it("applies table column alignment, nested lists, and task checkboxes", () => {
    const aligned = parseMarkdownBlocks(
      [
        "| Left | Center | Right |",
        "| :--- | :---: | ---: |",
        "| a | b | 10 |",
      ].join("\n"),
    );
    assert.equal(aligned.length, 1);
    assert.ok(aligned[0].kind === "html");
    assert.ok(aligned[0].html.includes('<th class="is-align-center">Center</th>'));
    assert.ok(aligned[0].html.includes('<td class="is-align-right">10</td>'));

    const nested = parseMarkdownBlocks("- parent\n  - child\n- [x] done\n- [ ] todo");
    assert.equal(nested.length, 1);
    assert.ok(nested[0].kind === "html");
    assert.ok(
      nested[0].html.includes('parent<ul class="src-ul"><li class="src-li">child</li></ul>'),
    );
    assert.ok(nested[0].html.includes("md-task-box is-checked"));
    assert.ok(nested[0].html.includes('class="md-task-box"'));
  });

  it("extracts fenced code blocks and marks unclosed ones incomplete while streaming", () => {
    const closed = parseMarkdownBlocks("```ts\nconst x = 1;\n```");
    assert.equal(closed.length, 1);
    assert.deepEqual(closed[0], {
      kind: "code",
      key: "c0",
      language: "ts",
      code: "const x = 1;",
      incomplete: false,
    });

    const open = parseMarkdownBlocks("```python\nprint(1)", { streaming: true });
    assert.equal(open.length, 1);
    assert.deepEqual(open[0], {
      kind: "code",
      key: "c0",
      language: "python",
      code: "print(1)",
      incomplete: true,
    });
  });

  it("omits inline style attrs on tables and preserves URLs with underscores, tildes, and parens", () => {
    const table = parseMarkdownBlocks("| A | B |\n| --- | --- |\n| 1 | 2 |");
    assert.equal(table.length, 1);
    assert.ok(table[0].kind === "html" && !table[0].html.includes("style="));

    const links = parseMarkdownBlocks(
      "See [api](https://example.com/_api_/v1), [t](https://example.com/~~x~~), and [wiki](https://en.wikipedia.org/wiki/Foo_(bar))",
    );
    assert.equal(links.length, 1);
    assert.ok(links[0].kind === "html");
    assert.ok(links[0].html.includes('href="https://example.com/_api_/v1"'));
    assert.ok(links[0].html.includes('href="https://example.com/~~x~~"'));
    assert.ok(links[0].html.includes('href="https://en.wikipedia.org/wiki/Foo_(bar)"'));
    assert.ok(links[0].html.includes('target="_blank" rel="noopener noreferrer"'));
  });

  it("fixes mixed lists, outer-pipeless tables, nested blockquotes, and escapes raw HTML/unsafe links", () => {
    const mixed = parseMarkdownBlocks("- bullet\n1. numbered");
    assert.equal(mixed.length, 2);
    assert.ok(mixed[0].kind === "html" && mixed[0].html.startsWith('<ul class="src-ul">'));
    assert.ok(mixed[1].kind === "html" && mixed[1].html.startsWith('<ol class="src-ol">'));

    const pipeless = parseMarkdownBlocks("A | B\n---|---\n1 | 2");
    assert.equal(pipeless.length, 1);
    assert.ok(
      pipeless[0].kind === "html" &&
        pipeless[0].html.startsWith('<div class="msg-table-wrap"><table class="msg-table">'),
    );

    const quote = parseMarkdownBlocks("> # Title\n> - item");
    assert.equal(quote.length, 1);
    assert.ok(quote[0].kind === "html");
    assert.ok(quote[0].html.includes('<blockquote class="md-quote">'));
    assert.ok(quote[0].html.includes('<h2 class="src-h">Title</h2>'));
    assert.ok(quote[0].html.includes('<ul class="src-ul">'));

    const xss = parseMarkdownBlocks(
      '<img src=x onerror=alert(1)> [bad](javascript:alert(1)) Literal @@INLINECODE0@@ and `real`',
    );
    assert.equal(xss.length, 1);
    assert.ok(xss[0].kind === "html");
    assert.ok(!xss[0].html.includes("<img"));
    assert.ok(!xss[0].html.includes('href="javascript:'));
    assert.ok(xss[0].html.includes("Literal @@INLINECODE0@@"));
    assert.ok(xss[0].html.includes('<code class="md-inline-code">real</code>'));
  });

  it("does not treat a single-line backtick literal as an unclosed code fence", () => {
    const blocks = parseMarkdownBlocks("```inline code```\n\nNext paragraph");
    assert.equal(blocks.length, 2);
    assert.ok(blocks[0].kind === "html");
    assert.ok(blocks[1].kind === "html" && blocks[1].html.includes("Next paragraph"));
  });

  it("allows mailto links without target=_blank while still blocking javascript links", () => {
    const blocks = parseMarkdownBlocks("[email](mailto:user@example.com) [bad](javascript:alert(1))");
    assert.equal(blocks.length, 1);
    assert.ok(blocks[0].kind === "html");
    assert.ok(blocks[0].html.includes('<a class="md-link" href="mailto:user@example.com">email</a>'));
    assert.ok(!blocks[0].html.includes("target=\"_blank\""));
    assert.ok(!blocks[0].html.includes('href="javascript:'));
  });

  it("renders page/slide/sheet markers, strips HTML comments, and styles GFM callouts in document mode", () => {
    const md = [
      "<!-- page:2 -->",
      "",
      "<!-- internal note -->",
      "",
      "<!-- slide:3 -->",
      "",
      "<!-- sheet:Q1<script> -->",
      "",
      "Текст <!-- hidden --> виден",
      "",
      "```html",
      "<!-- keep inside code -->",
      "```",
      "",
      "> [!NOTE]",
      "> Полезная деталь",
      "",
      "> [!WARNING] Опасная зона",
      "> Проверь данные",
      "",
      "> Обычная цитата",
    ].join("\n");

    const docBlocks = parseMarkdownBlocks(md, { allowDocumentImages: true });
    const docHtml = docBlocks.map((b) => (b.kind === "html" ? b.html : "")).join("\n");
    const codeBlock = docBlocks.find((b) => b.kind === "code");

    assert.ok(docHtml.includes('<div class="doc-page-break" aria-label="Страница 2"><span class="doc-page-label">Стр. 2</span></div>'));
    assert.ok(docHtml.includes('<div class="doc-page-break" aria-label="Слайд 3"><span class="doc-page-label">Слайд 3</span></div>'));
    assert.ok(docHtml.includes('Лист: Q1&lt;script&gt;'));
    assert.ok(!docHtml.includes("internal note"));
    assert.ok(!docHtml.includes("hidden"));
    assert.ok(docHtml.includes("Текст  виден") || docHtml.includes("Текст виден"));
    assert.ok(codeBlock && codeBlock.kind === "code" && codeBlock.code.includes("<!-- keep inside code -->"));
    assert.ok(docHtml.includes('<div class="doc-callout is-note">'));
    assert.ok(docHtml.includes("Примечание"));
    assert.ok(docHtml.includes("Полезная деталь"));
    assert.ok(docHtml.includes('<div class="doc-callout is-warn">'));
    assert.ok(docHtml.includes("Опасная зона"));
    assert.ok(docHtml.includes('<blockquote class="md-quote">'));

    const chatBlocks = parseMarkdownBlocks("<!-- page:2 -->\n\n> [!NOTE]\n> Text");
    const chatHtml = chatBlocks.map((b) => (b.kind === "html" ? b.html : "")).join("\n");
    assert.ok(!chatHtml.includes("doc-page-break"));
    assert.ok(chatHtml.includes("doc-callout is-note"));
  });

  it("renders inline and display math safely in document and chat modes while ignoring currency", () => {
    const md = [
      "Формула $E=mc^2$, сумма $\\text{Сумма}$ и цены $100 and $200, ($50) and ($20), $100-$200.",
      "",
      "$$",
      "\\frac{a}{b} + \\sqrt{n} + \\sqrt[3]{x} + \\sum_{i=1}^{n} i",
      "$$",
      "",
      "```tex",
      "$$\\frac{keep}{raw}$$",
      "```",
      "",
      "Код `$E=mc^2$` не трогаем.",
    ].join("\n");

    const docBlocks = parseMarkdownBlocks(md, { allowDocumentImages: true });
    const docHtml = docBlocks.map((b) => (b.kind === "html" ? b.html : "")).join("\n");

    assert.ok(docHtml.includes("doc-math-inline"));
    assert.ok(docHtml.includes("<sup>2</sup>"));
    assert.ok(docHtml.includes('<span class="doc-math-text">Сумма</span>'));
    assert.ok(docHtml.includes("$100 and $200"));
    assert.ok(docHtml.includes("($50) and ($20)"));
    assert.ok(docHtml.includes("$100-$200"));
    assert.ok(docHtml.includes("doc-math-block"));
    assert.ok(docHtml.includes("doc-math-frac"));
    assert.ok(docHtml.includes("doc-math-sqrt"));
    assert.ok(docHtml.includes('<sup class="doc-math-root">3</sup>'));
    assert.ok(docHtml.includes("∑"));
    assert.ok(docHtml.includes('<code class="md-inline-code">$E=mc^2$</code>'));
    assert.ok(!docHtml.includes("style="));

    const chatBlocks = parseMarkdownBlocks("Формула $E=mc^2$");
    const chatHtml = chatBlocks.map((b) => (b.kind === "html" ? b.html : "")).join("\n");
    assert.ok(chatHtml.includes("doc-math-inline"));
    assert.ok(chatHtml.includes("<sup>2</sup>"));
  });
});

describe("shared/markdown/math", () => {
  it("renders matrices, Greek symbols, operators, and escapes XSS without inline styles", () => {
    const matrix = renderMathExpression("\\begin{pmatrix} 1 & \\alpha \\\\ \\beta & 0 \\end{pmatrix}", true);
    assert.ok(matrix.includes("doc-math-matrix is-pmatrix"));
    assert.ok(matrix.includes('<span class="doc-math-matrix-grid">'));
    assert.ok(!matrix.includes("<table"));
    assert.ok(matrix.includes("α") && matrix.includes("β"));
    assert.ok(!matrix.includes("style="));

    const bmatrix = renderMathExpression("\\begin{Bmatrix} a & b \\\\ c & d \\end{Bmatrix}", false);
    assert.ok(bmatrix.includes("doc-math-matrix is-Bmatrix"));
    assert.ok(!bmatrix.includes("<table"));

    const xss = renderMathExpression("<script>alert(1)</script> \\text{<img src=x onerror=1>}", false);
    assert.ok(!xss.includes("<script>"));
    assert.ok(!xss.includes("<img"));
    assert.ok(xss.includes("&lt;") && xss.includes("&gt;"));
    assert.ok(xss.includes("&lt;img src=x onerror=1&gt;"));
    assert.ok(!xss.includes("style="));

    assert.equal(matchInlineMath("$100 and $200"), null);
    assert.equal(matchInlineMath("$100-$200"), null);
    assert.deepEqual(matchInlineMath("$E=mc^2$"), { raw: "$E=mc^2$", text: "E=mc^2" });
  });

  it("renders math accent commands cleanly without inline styles and escapes XSS", () => {
    const hatSub = renderMathExpression("\\hat{y}_i", false);
    assert.equal(
      hatSub,
      '<span class="doc-math-inline"><span class="doc-math-accent is-hat"><span class="doc-math-accent-mark">^</span><span class="doc-math-var">y</span></span><sub><span class="doc-math-var">i</span></sub></span>',
    );
    assert.ok(!hatSub.includes("style="));

    const hatCyr = renderMathExpression("\\hat{\\text{Сумма}}", false);
    assert.ok(hatCyr.includes('<span class="doc-math-accent is-hat"><span class="doc-math-accent-mark">^</span><span class="doc-math-text">Сумма</span></span>'));
    assert.ok(!hatCyr.includes("style="));

    const overline = renderMathExpression("\\overline{A_1 + A_2}", false);
    assert.equal(
      overline,
      '<span class="doc-math-inline"><span class="doc-math-overline"><span class="doc-math-var">A</span><sub>1</sub> + <span class="doc-math-var">A</span><sub>2</sub></span></span>',
    );
    assert.ok(!overline.includes("style="));

    const bar = renderMathExpression("\\bar{A}", false);
    assert.equal(
      bar,
      '<span class="doc-math-inline"><span class="doc-math-overline"><span class="doc-math-var">A</span></span></span>',
    );
    assert.ok(!bar.includes("style="));

    const tilde = renderMathExpression("\\tilde{x}", false);
    assert.ok(tilde.includes('<span class="doc-math-accent is-tilde"><span class="doc-math-accent-mark">~</span><span class="doc-math-var">x</span></span>'));
    assert.ok(!tilde.includes("style="));

    const dot = renderMathExpression("\\dot{x}", false);
    assert.ok(dot.includes('<span class="doc-math-accent is-dot"><span class="doc-math-accent-mark">˙</span><span class="doc-math-var">x</span></span>'));
    assert.ok(!dot.includes("style="));

    const vec = renderMathExpression("\\vec{v}", false);
    assert.ok(vec.includes('<span class="doc-math-accent is-vec"><span class="doc-math-accent-mark">→</span><span class="doc-math-var">v</span></span>'));
    assert.ok(!vec.includes("style="));

    const xss = renderMathExpression("\\hat{<script>alert(1)</script>} \\overline{<img src=x onerror=1>}", false);
    assert.ok(!xss.includes("<script>"));
    assert.ok(!xss.includes("<img"));
    assert.ok(xss.includes("&lt;") && xss.includes("&gt;"));
    assert.ok(!xss.includes("style="));
  });

  it("renders unbraced text/font commands without double-escaping HTML spans", () => {
    const mathrm = renderMathExpression("\\mathrm x", false);
    assert.ok(!mathrm.includes("&lt;span"));
    assert.equal(
      mathrm,
      '<span class="doc-math-inline"><span class="doc-math-text"><span class="doc-math-var">x</span></span></span>',
    );

    const boldAlpha = renderMathExpression("\\mathbf\\alpha", false);
    assert.ok(!boldAlpha.includes("&lt;span"));
    assert.equal(
      boldAlpha,
      '<span class="doc-math-inline"><span class="doc-math-bold">α</span></span>',
    );
  });

  it("blocks prototype-chain command lookups, deep brace-free recursion, and stacks inline big-op limits after symbol", () => {
    const proto = renderMathExpression("\\constructor \\toString \\__proto__", false);
    assert.ok(proto.includes("\\constructor"));
    assert.ok(proto.includes("\\toString"));
    assert.ok(!proto.includes("function Object"));

    const deepFrac = renderMathExpression(`${"\\frac".repeat(60)}a b`, false);
    assert.ok(deepFrac.includes("doc-math-frac"));
    const deepLeft = renderMathExpression(`${"\\left".repeat(60)}(`, false);
    assert.ok(deepLeft.includes("\\left"));
    const deepHat = renderMathExpression(`${"\\hat".repeat(60)}x`, false);
    assert.ok(deepHat.includes("doc-math-accent"));

    const inlineSum = renderMathExpression("\\sum_{i=1}^n", false);
    assert.ok(inlineSum.includes('class="doc-math-op is-inline"'));
    assert.ok(
      inlineSum.indexOf("∑") < inlineSum.indexOf('class="doc-math-op-limits"'),
      "inline operator symbol must precede stacked limits",
    );
    assert.ok(inlineSum.indexOf('class="doc-math-op-sup"') < inlineSum.indexOf('class="doc-math-op-sub"'));
  });

  it("streams 4-column piped table rows only after newline without flickering", () => {
    const header = "| A | B | C | D |\n| --- | --- | --- | --- |\n";
    const partialSteps = [
      "| 1 |",
      "| 1 | 2",
      "| 1 | 2 |",
      "| 1 | 2 | 3 |",
      "| 1 | 2 | 3 | 4 |",
    ];
    for (const partial of partialSteps) {
      const blocks = parseMarkdownBlocks(header + partial, { streaming: true });
      assert.equal(blocks.length, 1);
      assert.ok(blocks[0].kind === "html" && blocks[0].table);
      assert.equal(blocks[0].table.headers.length, 4);
      assert.equal(blocks[0].table.rows.length, 0, `partial row leaked for: ${partial}`);
      assert.equal(blocks[0].table.incomplete, true);
    }

    const rowDone = parseMarkdownBlocks(header + "| 1 | 2 | 3 | 4 |\n", { streaming: true });
    assert.equal(rowDone.length, 1);
    assert.ok(rowDone[0].kind === "html" && rowDone[0].table);
    assert.equal(rowDone[0].table.rows.length, 1);
    assert.deepEqual(rowDone[0].table.rows[0], ["1", "2", "3", "4"]);
    assert.equal(rowDone[0].table.incomplete, true);

    const nextPartial = parseMarkdownBlocks(
      header + "| 1 | 2 | 3 | 4 |\n| 5 | 6 |",
      { streaming: true },
    );
    assert.ok(nextPartial[0].kind === "html" && nextPartial[0].table);
    assert.equal(nextPartial[0].table.rows.length, 1);

    const closedTable = parseMarkdownBlocks(
      header + "| 1 | 2 | 3 | 4 |\n\n",
      { streaming: true },
    );
    assert.ok(closedTable[0].kind === "html" && closedTable[0].table);
    assert.equal(closedTable[0].table.incomplete, undefined);
  });

  it("hides incomplete table separator and outer-pipeless streaming rows until newline", () => {
    const partialSep = parseMarkdownBlocks(
      "Вступление\n\n| A | B | C | D |\n| --- | ---",
      { streaming: true },
    );
    assert.equal(partialSep.length, 1);
    assert.ok(partialSep[0].kind === "html" && !partialSep[0].table);
    assert.ok(partialSep[0].html.includes("Вступление"));

    const pipelessPending = parseMarkdownBlocks("A | B\n--- | ---\n1 | 2", { streaming: true });
    assert.equal(pipelessPending.length, 1);
    assert.ok(pipelessPending[0].kind === "html" && pipelessPending[0].table);
    assert.equal(pipelessPending[0].table.rows.length, 0);

    const pipelessDone = parseMarkdownBlocks("A | B\n--- | ---\n1 | 2\n", { streaming: true });
    assert.equal(pipelessDone.length, 1);
    assert.ok(pipelessDone[0].kind === "html" && pipelessDone[0].table);
    assert.equal(pipelessDone[0].table.rows.length, 1);

    const pipelessPartialSep = parseMarkdownBlocks("A | B\n--- | --", { streaming: true });
    assert.equal(pipelessPartialSep.length, 1);
    assert.ok(pipelessPartialSep[0].kind === "html" && !pipelessPartialSep[0].table);
  });

  it("renders final table row when streaming is false and exposes aligned inline cells", () => {
    const md = [
      "| Col | Num | Link |",
      "| :--- | ---: | :---: |",
      "| **ok** | `42` | [docs](https://example.com) |",
    ].join("\n");
    const blocks = parseMarkdownBlocks(md, { streaming: false });
    assert.equal(blocks.length, 1);
    assert.ok(blocks[0].kind === "html" && blocks[0].table);
    assert.equal(blocks[0].table.incomplete, undefined);
    assert.deepEqual(blocks[0].table.align, ["left", "right", "center"]);
    assert.equal(blocks[0].table.rows.length, 1);
    assert.ok(blocks[0].table.rows[0][0].includes("<strong>ok</strong>"));
    assert.ok(blocks[0].table.rows[0][1].includes('<code class="md-inline-code">42</code>'));
    assert.ok(blocks[0].table.rows[0][2].includes('href="https://example.com"'));
    assert.ok(blocks[0].html.includes('class="is-align-right"'));
    assert.ok(blocks[0].html.includes('class="is-align-center"'));
  });

  it("extracts clean copyText on blockquotes and callouts only", () => {
    const md = [
      "Обычный абзац без кнопки.",
      "",
      "> Первая строка письма  ",
      "> Вторая строка",
      ">",
      "> Второй абзац с **важным** &amp;lt;tag&amp;gt;.",
      "",
      "> [!NOTE] Важное замечание",
      "> Деталь 1",
    ].join("\n");
    const blocks = parseMarkdownBlocks(md);
    assert.equal(blocks.length, 3);
    assert.ok(blocks[0].kind === "html" && blocks[0].copyText === undefined);
    assert.ok(blocks[1].kind === "html" && blocks[1].copyText);
    assert.equal(
      blocks[1].copyText,
      "Первая строка письма\nВторая строка\n\nВторой абзац с важным &lt;tag&gt;.",
    );
    assert.ok(!blocks[1].copyText.includes("> "));
    assert.ok(blocks[2].kind === "html" && blocks[2].copyText);
    assert.ok(blocks[2].copyText.includes("Важное замечание"));
    assert.ok(blocks[2].copyText.includes("Деталь 1"));
  });

  it("serializes tables to Excel-ready TSV and converts HTML lists/entities cleanly", () => {
    assert.equal(
      htmlToPlainText("<ul><li>One</li><li>Two &amp; Three</li></ul><p>End&nbsp;here</p>"),
      "- One\n- Two & Three\nEnd here",
    );

    const tsv = tableDataToTsv({
      headers: ["Name", "Note", "Link"],
      align: ["left", "left", "left"],
      rows: [
        [
          "<strong>Alpha</strong>",
          "line1<br>line2",
          '<a href="https://example.com">docs</a>',
        ],
        ["Say &quot;hi&quot;", "a\tb", "<code>42</code>"],
      ],
    });
    assert.equal(
      tsv,
      'Name\tNote\tLink\nAlpha\t"line1\nline2"\tdocs\n"Say ""hi"""\t"a\tb"\t42',
    );

    const headerless = tableDataToTsv({
      headers: ["", ""],
      align: [null, null],
      rows: [["10", "20"], ["30", "40"]],
    });
    assert.equal(headerless, "10\t20\n30\t40");
  });
});

describe("shared/markdown/tableSort", () => {
  it("cycles sort direction none -> ascending -> descending -> none and resets on column change", () => {
    assert.deepEqual(nextTableSort(null, 1), { column: 1, direction: "ascending" });
    assert.deepEqual(nextTableSort({ column: 1, direction: "ascending" }, 1), {
      column: 1,
      direction: "descending",
    });
    assert.equal(nextTableSort({ column: 1, direction: "descending" }, 1), null);
    assert.deepEqual(nextTableSort({ column: 1, direction: "descending" }, 0), {
      column: 0,
      direction: "ascending",
    });
  });

  it("parses numeric formats conservatively without mangling dates or versions", () => {
    assert.equal(parseNumericCell("42"), 42);
    assert.equal(parseNumericCell("−3,5"), -3.5);
    assert.equal(parseNumericCell("1 250,75 ₽"), 1250.75);
    assert.equal(parseNumericCell("$1,200.50"), 1200.5);
    assert.equal(parseNumericCell("1.200,50 €"), 1200.5);
    assert.equal(parseNumericCell("98,4%"), 98.4);
    assert.equal(parseNumericCell("—"), null);
    assert.equal(parseNumericCell(""), null);
    assert.equal(parseNumericCell("2025-01-02"), null);
    assert.equal(parseNumericCell("1.2.3"), null);
    assert.equal(parseNumericCell("Phase 2"), null);
  });

  it("sorts numeric columns numerically, text columns with RU/EN locale, and keeps empties last", () => {
    const numRows = [
      ["<strong>c</strong>", "100"],
      ["a", "—"],
      ["b", "20"],
      ["d", "3"],
      ["e", ""],
    ];
    const ascNum = sortTableRows(numRows, { column: 1, direction: "ascending" });
    assert.deepEqual(
      ascNum.map((e) => e.originalIdx),
      [3, 2, 0, 1, 4],
    );
    const descNum = sortTableRows(numRows, { column: 1, direction: "descending" });
    assert.deepEqual(
      descNum.map((e) => e.originalIdx),
      [0, 2, 3, 1, 4],
    );

    const textRows = [["яблоко"], ["Арбуз"], ["beta"], ["alpha"], ["—"]];
    const ascText = sortTableRows(textRows, { column: 0, direction: "ascending" });
    assert.equal(ascText[ascText.length - 1].originalIdx, 4);
    const alphaIdx = ascText.findIndex((e) => e.originalIdx === 3);
    const betaIdx = ascText.findIndex((e) => e.originalIdx === 2);
    const arbuzIdx = ascText.findIndex((e) => e.originalIdx === 1);
    const yablokoIdx = ascText.findIndex((e) => e.originalIdx === 0);
    assert.ok(alphaIdx < betaIdx, "alpha should precede beta");
    assert.ok(arbuzIdx < yablokoIdx, "Арбуз should precede яблоко");

    const unsorted = sortTableRows(numRows, null);
    assert.deepEqual(
      unsorted.map((e) => e.originalIdx),
      [0, 1, 2, 3, 4],
    );
  });
});

describe("shared/markdown/highlight", () => {
  it("escapes safely before the lazy highlight engine is loaded and highlights after", async () => {
    const asyncPy = await highlightCodeAsync("def f():\n    return 1", "py");
    assert.equal(asyncPy.id, "python");
    assert.equal(asyncPy.label, "python");
    assert.ok(asyncPy.html.includes("hljs-keyword"));

    await loadHighlightEngine();
    const tsx = highlightCode("const a: number = 1;", "tsx");
    assert.equal(tsx.id, "typescript");
    assert.equal(tsx.label, "tsx");
    assert.ok(tsx.html.includes("hljs-keyword"));
  });

  it("escapes HTML for unknown languages and plaintext", () => {
    const res = highlightCode('<script>"xss"</script>', "unknown-lang");
    assert.equal(res.id, "plaintext");
    assert.equal(res.label, "unknown-lang");
    assert.equal(res.html, "&lt;script&gt;&quot;xss&quot;&lt;/script&gt;");
  });
});
