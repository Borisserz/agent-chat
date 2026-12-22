import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { highlightCode } from "../src/shared/markdown/highlight.ts";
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
});

describe("shared/markdown/highlight", () => {
  it("resolves language aliases and highlights known syntax", () => {
    const py = highlightCode("def f():\n    return 1", "py");
    assert.equal(py.id, "python");
    assert.equal(py.label, "python");
    assert.ok(py.html.includes("hljs-keyword"));

    const tsx = highlightCode("const a: number = 1;", "tsx");
    assert.equal(tsx.id, "typescript");
    assert.equal(tsx.label, "tsx");
  });

  it("escapes HTML for unknown languages and plaintext", () => {
    const res = highlightCode('<script>"xss"</script>', "unknown-lang");
    assert.equal(res.id, "plaintext");
    assert.equal(res.label, "unknown-lang");
    assert.equal(res.html, "&lt;script&gt;&quot;xss&quot;&lt;/script&gt;");
  });
});
