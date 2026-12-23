import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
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
});
