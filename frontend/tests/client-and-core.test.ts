import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  AUTH_EXPIRED_EVENT,
  apiFetch,
  apiJson,
  apiStreamOrNoContent,
} from "../src/api/client.ts";
import { ApiError } from "../src/core/errors.ts";
import {
  formatDateShort,
  formatDateTime,
  formatNumber,
  formatUserRole,
  getInitials,
} from "../src/core/format.ts";
import { escapeHtml } from "../src/core/sanitize.ts";
import { readStorage, removeStorage, writeStorage } from "../src/core/storage.ts";

describe("core/format", () => {
  it("computes initials consistently from name and email", () => {
    assert.equal(getInitials("Борис Сержанович", "b@example.com"), "БС");
    assert.equal(getInitials("Борис", "b@example.com"), "БО");
    assert.equal(getInitials("  ", "alice@example.com"), "AL");
    assert.equal(getInitials(null, ""), "?");
    assert.equal(getInitials(undefined, undefined), "?");
  });

  it("formats numbers and handles empty or invalid dates", () => {
    assert.ok(formatNumber(12345).includes("12"));
    assert.equal(formatDateTime(null), "—");
    assert.equal(formatDateTime("not-a-date"), "—");
    assert.equal(formatDateShort(""), "—");
    assert.equal(formatDateShort("invalid"), "—");
  });

  it("localizes known user roles and falls back to the raw value", () => {
    assert.equal(formatUserRole("admin"), "Администратор");
    assert.equal(formatUserRole("user"), "Пользователь");
    assert.equal(formatUserRole("auditor"), "auditor");
  });
});

describe("core/sanitize", () => {
  it("escapes HTML special characters including single quotes", () => {
    assert.equal(
      escapeHtml(`<a href='x' title="y">&</a>`),
      "&lt;a href=&#39;x&#39; title=&quot;y&quot;&gt;&amp;&lt;/a&gt;",
    );
  });
});

describe("core/storage", () => {
  it("reads, writes, removes, and tolerates throwing storage backends", () => {
    const map = new Map<string, string>();
    const okStorage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
      removeItem: (k: string) => {
        map.delete(k);
      },
    };
    assert.equal(writeStorage("k", "v", okStorage), true);
    assert.equal(readStorage("k", okStorage), "v");
    assert.equal(removeStorage("k", okStorage), true);
    assert.equal(readStorage("k", okStorage), null);

    const broken = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("quota");
      },
      removeItem: () => {
        throw new Error("denied");
      },
    };
    assert.equal(readStorage("k", broken), null);
    assert.equal(writeStorage("k", "v", broken), false);
    assert.equal(removeStorage("k", broken), false);
  });
});

describe("api/client", () => {
  const originalFetch = globalThis.fetch;
  const originalWindow = (globalThis as { window?: unknown }).window;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
  });

  it("refuses cross-origin absolute URLs so cookies cannot leak", async () => {
    let called = false;
    globalThis.fetch = (async () => {
      called = true;
      return new Response("ok");
    }) as typeof fetch;

    await assert.rejects(
      () => apiFetch("https://evil.example/steal"),
      /Refusing cross-origin API request/,
    );
    await assert.rejects(
      () => apiFetch("//evil.example/steal"),
      /Refusing cross-origin API request/,
    );
    assert.equal(called, false);
  });

  it("emits AUTH_EXPIRED_EVENT on 401 except for auth endpoints", async () => {
    const events: string[] = [];
    (globalThis as { window?: unknown }).window = {
      dispatchEvent: (event: Event) => {
        events.push(event.type);
        return true;
      },
    };
    globalThis.fetch = (async () => new Response(null, { status: 401 })) as typeof fetch;

    await apiFetch("/api/auth/signin");
    await apiFetch("/api/auth/signup");
    await apiFetch("/api/auth/me");
    await apiFetch("/api/auth/signout");
    await apiFetch("/api/auth/me?check=1");
    assert.deepEqual(events, []);

    await apiFetch("/api/chats");
    assert.deepEqual(events, [AUTH_EXPIRED_EVENT]);
  });

  it("handles 204 cleanly and parses FastAPI error details", async () => {
    globalThis.fetch = (async () => new Response(null, { status: 204 })) as typeof fetch;
    assert.equal(await apiJson("/api/chats/1", { method: "DELETE" }), undefined);
    assert.equal(await apiStreamOrNoContent("/api/chats/1/stream"), null);

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ detail: "Чат не найден" }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      })) as typeof fetch;

    await assert.rejects(
      () => apiStreamOrNoContent("/api/chats/missing/stream"),
      (err: unknown) => err instanceof ApiError && err.status === 404 && err.detail === "Чат не найден",
    );
  });

  it("maps HTML/empty proxy 413, 429, 502, and 504 errors to Russian fallbacks", async () => {
    const cases: Array<[number, string, RegExp]> = [
      [413, "Request Entity Too Large", /слишком большой/i],
      [429, "Too Many Requests", /слишком много запросов/i],
      [502, "Bad Gateway", /временно недоступен/i],
      [504, "Gateway Timeout", /не успел ответить/i],
    ];
    for (const [status, statusText, pattern] of cases) {
      globalThis.fetch = (async () =>
        new Response("<html>error</html>", {
          status,
          statusText,
          headers: { "Content-Type": "text/html" },
        })) as typeof fetch;

      await assert.rejects(
        () => apiJson("/api/chats"),
        (err: unknown) => err instanceof ApiError && err.status === status && pattern.test(err.detail),
      );
    }
  });

  it("throws ApiError on invalid or non-JSON 200 responses in apiJson", async () => {
    globalThis.fetch = (async () =>
      new Response("<html>SPA fallback</html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      })) as typeof fetch;

    await assert.rejects(
      () => apiJson("/api/chats"),
      (err: unknown) =>
        err instanceof ApiError && err.status === 200 && err.errorCode === "invalid_json",
    );

    globalThis.fetch = (async () =>
      new Response("{broken", {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as typeof fetch;

    await assert.rejects(
      () => apiJson("/api/config"),
      (err: unknown) =>
        err instanceof ApiError && err.status === 200 && err.errorCode === "invalid_json",
    );
  });
});
