import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ApiError,
  formatErrorDetail,
  getErrorMessage,
  isAbortError,
} from "../src/core/errors.ts";

describe("core/errors", () => {
  it("constructs ApiError with status, detail, and fallback", () => {
    const err = new ApiError(422, "Некорректный запрос", { detail: "x" });
    assert.equal(err.name, "ApiError");
    assert.equal(err.status, 422);
    assert.equal(err.detail, "Некорректный запрос");
    assert.equal(err.message, "Некорректный запрос");

    const empty = new ApiError(500, "");
    assert.equal(empty.detail, "HTTP 500");
    assert.equal(empty.message, "HTTP 500");

    const coded = new ApiError(400, "Лимит", { error_code: "chat_file_limit" }, "chat_file_limit");
    assert.equal(coded.errorCode, "chat_file_limit");
  });

  it("formats string, FastAPI validation array, and fallback details", () => {
    assert.equal(formatErrorDetail("Ошибка сервера", "fallback"), "Ошибка сервера");
    assert.equal(
      formatErrorDetail(
        [{ msg: "field required" }, "extra detail", { msg: "   " }, 42],
        "fallback",
      ),
      "field required; extra detail",
    );
    assert.equal(formatErrorDetail("   ", "fallback"), "fallback");
    assert.equal(formatErrorDetail(null, "fallback"), "fallback");
    assert.equal(formatErrorDetail([], "fallback"), "fallback");
  });

  it("extracts readable error messages", () => {
    assert.equal(getErrorMessage(new ApiError(403, "Доступ запрещён"), "fb"), "Доступ запрещён");
    assert.equal(getErrorMessage(new Error("boom"), "fb"), "boom");
    assert.equal(getErrorMessage(new Error("   "), "fb"), "fb");
    assert.equal(getErrorMessage("raw", "fb"), "fb");
  });

  it("detects AbortError instances from DOMException and Error", () => {
    assert.equal(isAbortError(new DOMException("aborted", "AbortError")), true);
    const err = new Error("aborted");
    err.name = "AbortError";
    assert.equal(isAbortError(err), true);
    assert.equal(isAbortError(new Error("other")), false);
    assert.equal(isAbortError({ name: "AbortError" }), false);
    assert.equal(isAbortError(null), false);
  });
});
