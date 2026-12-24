import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { STORAGE_KEYS } from "../src/core/storage.ts";
import {
  applyWinter,
  defaultWinterPreferences,
  isWinterSeason,
  readWinterPreferences,
  saveWinterPreferences,
  subscribeWinter,
  updateWinterPreferences,
  type WinterPreferences,
} from "../src/core/winter.ts";

class MockStorageEvent extends Event {
  readonly key: string | null;
  constructor(type: string, key: string | null) {
    super(type);
    this.key = key;
  }
}

describe("core/winter", () => {
  const originalWindow = (globalThis as { window?: unknown }).window;
  const originalDocument = (globalThis as { document?: unknown }).document;
  const originalLocalStorage = (globalThis as { localStorage?: unknown }).localStorage;

  let store: Map<string, string>;
  let dataset: Record<string, string | undefined>;
  let target: EventTarget;

  beforeEach(() => {
    store = new Map<string, string>();
    dataset = {};
    target = new EventTarget();

    const localStorageStub = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
    };

    (globalThis as { localStorage?: unknown }).localStorage = localStorageStub;
    (globalThis as { window?: unknown }).window = {
      localStorage: localStorageStub,
      addEventListener: target.addEventListener.bind(target),
      removeEventListener: target.removeEventListener.bind(target),
      dispatchEvent: target.dispatchEvent.bind(target),
    };
    (globalThis as { document?: unknown }).document = {
      documentElement: { dataset },
    };
  });

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
    if (originalDocument === undefined) {
      delete (globalThis as { document?: unknown }).document;
    } else {
      (globalThis as { document?: unknown }).document = originalDocument;
    }
    if (originalLocalStorage === undefined) {
      delete (globalThis as { localStorage?: unknown }).localStorage;
    } else {
      (globalThis as { localStorage?: unknown }).localStorage = originalLocalStorage;
    }
  });

  it("detects winter season for Dec, Jan, and Feb only", () => {
    assert.equal(isWinterSeason(new Date(2026, 11, 1)), true);
    assert.equal(isWinterSeason(new Date(2026, 0, 15)), true);
    assert.equal(isWinterSeason(new Date(2026, 1, 28)), true);

    for (let month = 2; month <= 10; month += 1) {
      assert.equal(isWinterSeason(new Date(2026, month, 10)), false);
    }
  });

  it("builds seasonal default preferences", () => {
    assert.deepEqual(defaultWinterPreferences(new Date(2026, 11, 24)), {
      enabled: true,
      intensity: "medium",
      garland: true,
      snowman: true,
    });
    assert.deepEqual(defaultWinterPreferences(new Date(2026, 6, 1)), {
      enabled: false,
      intensity: "medium",
      garland: true,
      snowman: true,
    });
  });

  it("reads defaults when storage is missing, corrupt, or non-object", () => {
    const defaults = defaultWinterPreferences();
    assert.deepEqual(readWinterPreferences(), defaults);

    store.set(STORAGE_KEYS.winter, "{broken-json");
    assert.deepEqual(readWinterPreferences(), defaults);

    store.set(STORAGE_KEYS.winter, "[]");
    assert.deepEqual(readWinterPreferences(), defaults);

    store.set(STORAGE_KEYS.winter, "null");
    assert.deepEqual(readWinterPreferences(), defaults);

    store.set(STORAGE_KEYS.winter, "42");
    assert.deepEqual(readWinterPreferences(), defaults);
  });

  it("validates individual fields and falls back per field on partial/invalid data", () => {
    const valid: WinterPreferences = {
      enabled: false,
      intensity: "blizzard",
      garland: false,
      snowman: true,
    };
    store.set(STORAGE_KEYS.winter, JSON.stringify(valid));
    assert.deepEqual(readWinterPreferences(), valid);

    const defaults = defaultWinterPreferences();
    store.set(
      STORAGE_KEYS.winter,
      JSON.stringify({
        enabled: "yes",
        intensity: "hurricane",
        garland: false,
        snowman: 1,
      }),
    );
    assert.deepEqual(readWinterPreferences(), {
      enabled: defaults.enabled,
      intensity: defaults.intensity,
      garland: false,
      snowman: defaults.snowman,
    });
  });

  it("applies dataset attributes to documentElement", () => {
    applyWinter({
      enabled: true,
      intensity: "light",
      garland: true,
      snowman: true,
    });
    assert.equal(dataset.winter, "on");
    assert.equal(dataset.winterIntensity, "light");

    applyWinter({
      enabled: false,
      intensity: "blizzard",
      garland: false,
      snowman: false,
    });
    assert.equal(dataset.winter, "off");
    assert.equal(dataset.winterIntensity, "blizzard");
  });

  it("saves, patches, syncs DOM dataset, and emits change events", () => {
    let calls = 0;
    const unsubscribe = subscribeWinter(() => {
      calls += 1;
    });

    const saved = saveWinterPreferences({
      enabled: true,
      intensity: "light",
      garland: false,
      snowman: true,
    });
    assert.deepEqual(saved, {
      enabled: true,
      intensity: "light",
      garland: false,
      snowman: true,
    });
    assert.deepEqual(JSON.parse(store.get(STORAGE_KEYS.winter) ?? ""), saved);
    assert.equal(dataset.winter, "on");
    assert.equal(dataset.winterIntensity, "light");
    assert.equal(calls, 1);

    const patched = updateWinterPreferences({ intensity: "blizzard", enabled: false });
    assert.deepEqual(patched, {
      enabled: false,
      intensity: "blizzard",
      garland: false,
      snowman: true,
    });
    assert.equal(dataset.winter, "off");
    assert.equal(dataset.winterIntensity, "blizzard");
    assert.equal(calls, 2);

    unsubscribe();
    updateWinterPreferences({ enabled: true });
    assert.equal(calls, 2);
  });

  it("syncs across tabs on storage event for winter key only", () => {
    let calls = 0;
    const unsubscribe = subscribeWinter(() => {
      calls += 1;
    });

    target.dispatchEvent(new MockStorageEvent("storage", STORAGE_KEYS.theme));
    assert.equal(calls, 0);

    store.set(
      STORAGE_KEYS.winter,
      JSON.stringify({
        enabled: false,
        intensity: "blizzard",
        garland: true,
        snowman: false,
      }),
    );
    target.dispatchEvent(new MockStorageEvent("storage", STORAGE_KEYS.winter));
    assert.equal(calls, 1);
    assert.equal(dataset.winter, "off");
    assert.equal(dataset.winterIntensity, "blizzard");

    unsubscribe();
    target.dispatchEvent(new MockStorageEvent("storage", STORAGE_KEYS.winter));
    assert.equal(calls, 1);
  });
});
