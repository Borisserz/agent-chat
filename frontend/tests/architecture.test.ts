import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, relative, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const FRONTEND_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SRC_ROOT = resolve(FRONTEND_ROOT, "src");
const SUFFIXES = [".ts", ".tsx", "/index.ts", "/index.tsx"];

function walkSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = resolve(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      out.push(...walkSourceFiles(full));
    } else if (full.endsWith(".ts") || full.endsWith(".tsx")) {
      out.push(full);
    }
  }
  return out.sort();
}

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function extractRelativeImports(source: string): string[] {
  const clean = stripComments(source);
  const specifiers: string[] = [];
  const patterns = [
    /\b(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["'](\.[^"']+)["']/g,
    /\bimport\s*\(\s*["'](\.[^"']+)["']\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of clean.matchAll(pattern)) {
      const spec = match[1];
      if (!spec.endsWith(".css")) {
        specifiers.push(spec);
      }
    }
  }
  return [...new Set(specifiers)];
}

function resolveModule(fromFile: string, specifier: string): string | null {
  const base = resolve(dirname(fromFile), specifier);
  if (existsSync(base) && statSync(base).isFile()) return base;
  if (!extname(base)) {
    for (const suffix of SUFFIXES) {
      const candidate = `${base}${suffix}`;
      if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
    }
  }
  return null;
}

function classifyLayer(absPath: string): { layer: string; feature?: string } {
  const rel = relative(SRC_ROOT, absPath).replace(/\\/g, "/");
  if (rel === "main.tsx") return { layer: "main" };
  const parts = rel.split("/");
  if (parts[0] === "features" && parts.length >= 2) {
    return { layer: "features", feature: parts[1] };
  }
  return { layer: parts[0] };
}

const ALLOWED_TARGETS: Record<string, string[]> = {
  types: ["types"],
  core: ["types", "core"],
  api: ["types", "core", "api"],
  shared: ["types", "core", "api", "shared"],
  features: ["types", "core", "api", "shared", "features"],
  app: ["types", "core", "api", "shared", "features", "app"],
  main: ["types", "core", "api", "shared", "features", "app", "main"],
};

function buildGraph(): { files: string[]; edges: Map<string, string[]>; unresolved: string[] } {
  const files = walkSourceFiles(SRC_ROOT).filter((f) => !f.endsWith(".d.ts"));
  const edges = new Map<string, string[]>();
  const unresolved: string[] = [];

  for (const file of files) {
    const source = readFileSync(file, "utf8");
    const targets: string[] = [];
    for (const spec of extractRelativeImports(source)) {
      const target = resolveModule(file, spec);
      if (!target) {
        unresolved.push(`${relative(SRC_ROOT, file)} -> ${spec}`);
      } else {
        targets.push(target);
      }
    }
    edges.set(file, targets);
  }
  return { files, edges, unresolved };
}

describe("architecture guardrails", () => {
  const { files, edges, unresolved } = buildGraph();

  it("has zero unresolved relative imports and zero circular dependencies", () => {
    assert.deepEqual(unresolved, []);

    const color = new Map<string, 0 | 1 | 2>();
    const stack: string[] = [];
    const cycles: string[] = [];

    const visit = (node: string) => {
      color.set(node, 1);
      stack.push(node);
      for (const next of edges.get(node) ?? []) {
        const state = color.get(next) ?? 0;
        if (state === 1) {
          const start = stack.indexOf(next);
          cycles.push([...stack.slice(start), next].map((p) => relative(SRC_ROOT, p)).join(" -> "));
        } else if (state === 0) {
          visit(next);
        }
      }
      stack.pop();
      color.set(node, 2);
    };

    for (const file of files) {
      if ((color.get(file) ?? 0) === 0) visit(file);
    }
    assert.deepEqual(cycles, []);
  });

  it("enforces strict 7-layer DAG with zero cross-feature or upward imports", () => {
    const violations: string[] = [];
    for (const file of files) {
      const from = classifyLayer(file);
      const allowed = ALLOWED_TARGETS[from.layer];
      if (!allowed) continue;
      for (const target of edges.get(file) ?? []) {
        const to = classifyLayer(target);
        if (!allowed.includes(to.layer)) {
          violations.push(`${relative(SRC_ROOT, file)} -> ${relative(SRC_ROOT, target)}`);
        } else if (from.layer === "features" && to.layer === "features" && from.feature !== to.feature) {
          violations.push(`cross-feature: ${relative(SRC_ROOT, file)} -> ${relative(SRC_ROOT, target)}`);
        }
      }
    }
    assert.deepEqual(violations, []);
  });

  it("encapsulates features behind barrel exports (or lazy AdminTabContent) when imported from app/", () => {
    const violations: string[] = [];
    for (const file of files) {
      if (classifyLayer(file).layer !== "app") continue;
      for (const target of edges.get(file) ?? []) {
        const rel = relative(SRC_ROOT, target).replace(/\\/g, "/");
        if (!rel.startsWith("features/")) continue;
        const isBarrel = /^features\/[^/]+\/index\.ts$/.test(rel);
        const isLazyAdmin = rel === "features/admin/AdminTabContent.tsx";
        if (!isBarrel && !isLazyAdmin) {
          violations.push(`${relative(SRC_ROOT, file)} -> ${rel}`);
        }
      }
    }
    assert.deepEqual(violations, []);
  });

  it("keeps security invariants and prevents orphan types/index.ts barrel", () => {
    const sanitizeSource = readFileSync(resolve(SRC_ROOT, "core/sanitize.ts"), "utf8");
    const allowedAttrMatch = sanitizeSource.match(/const ALLOWED_ATTR\s*=\s*\[([\s\S]*?)\];/);
    assert.ok(allowedAttrMatch, "ALLOWED_ATTR array must exist in core/sanitize.ts");
    assert.equal(/"style"/.test(allowedAttrMatch[1]), false, "ALLOWED_ATTR must not allow style");
    assert.equal(existsSync(resolve(SRC_ROOT, "types/index.ts")), false, "types/index.ts must not exist");
  });
});
