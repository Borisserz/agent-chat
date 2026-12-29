import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  detectDatePreset,
  formatLocalDateInput,
  getDatePresetRange,
  localDateBoundaryIso,
  MAX_MODEL_CONTEXT_WINDOW,
  parseContext,
  parseTemperature,
} from "../src/features/admin/adminFormat.ts";

describe("admin/adminFormat validation helpers", () => {
  it("enforces integer bounds [1, 2_000_000] in parseContext", () => {
    assert.equal(MAX_MODEL_CONTEXT_WINDOW, 2_000_000);
    assert.equal(parseContext("1"), 1);
    assert.equal(parseContext("40000"), 40_000);
    assert.equal(parseContext(" 2000000 "), 2_000_000);

    assert.equal(parseContext(""), null);
    assert.equal(parseContext("   "), null);
    assert.equal(parseContext("0"), null);
    assert.equal(parseContext("-100"), null);
    assert.equal(parseContext("2000001"), null);
    assert.equal(parseContext("99999999"), null);
    assert.equal(parseContext("40000.5"), null);
    assert.equal(parseContext("abc"), null);
  });

  it("parses temperature within [0, 2] and accepts comma decimal separator", () => {
    assert.equal(parseTemperature("0"), 0);
    assert.equal(parseTemperature("0.7"), 0.7);
    assert.equal(parseTemperature("0,75"), 0.75);
    assert.equal(parseTemperature("2"), 2);

    assert.equal(parseTemperature(""), null);
    assert.equal(parseTemperature("-0.1"), null);
    assert.equal(parseTemperature("2.01"), null);
    assert.equal(parseTemperature("NaN"), null);
  });

  it("converts YYYY-MM-DD dates to local day boundaries in ISO format", () => {
    const startIso = localDateBoundaryIso("2026-12-29", false);
    const endIso = localDateBoundaryIso("2026-12-29", true);
    assert.ok(startIso && endIso);
    const start = new Date(startIso);
    const end = new Date(endIso);
    assert.equal(start.getFullYear(), 2026);
    assert.equal(start.getMonth(), 11);
    assert.equal(start.getDate(), 29);
    assert.equal(start.getHours(), 0);
    assert.equal(start.getMinutes(), 0);
    assert.equal(end.getHours(), 23);
    assert.equal(end.getMinutes(), 59);
    assert.equal(end.getSeconds(), 59);
    assert.equal(end.getMilliseconds(), 999);
    assert.equal(localDateBoundaryIso("", false), undefined);
    assert.equal(localDateBoundaryIso("2026/12/29", false), undefined);
  });

  it("formats local dates as YYYY-MM-DD and computes inclusive preset ranges", () => {
    const ref = new Date(2026, 0, 5, 14, 30, 0);
    assert.equal(formatLocalDateInput(ref), "2026-01-05");

    assert.deepEqual(getDatePresetRange("all", ref), { from: "", to: "" });
    assert.deepEqual(getDatePresetRange("7d", ref), {
      from: "2025-12-30",
      to: "2026-01-05",
    });
    assert.deepEqual(getDatePresetRange("30d", ref), {
      from: "2025-12-07",
      to: "2026-01-05",
    });

    assert.equal(detectDatePreset("", "", ref), "all");
    assert.equal(detectDatePreset("2025-12-30", "2026-01-05", ref), "7d");
    assert.equal(detectDatePreset("2025-12-07", "2026-01-05", ref), "30d");
    assert.equal(detectDatePreset("2025-12-01", "2026-01-05", ref), null);
    assert.equal(detectDatePreset("2025-12-30", "", ref), null);
  });
});
