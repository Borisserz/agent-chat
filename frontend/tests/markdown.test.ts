import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  highlightCode,
  highlightCodeAsync,
  loadHighlightEngine,
} from "../src/shared/markdown/highlight.ts";
import { parseMarkdownBlocks } from "../src/shared/markdown/parser.ts";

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
