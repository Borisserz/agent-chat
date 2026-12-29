import assert from "node:assert/strict";
import test from "node:test";
import { dayPart, homeGreeting } from "../src/features/chat/lib/homeGreeting";

test("day parts follow the local hour", () => {
  assert.equal(dayPart(5), "morning");
  assert.equal(dayPart(11), "morning");
  assert.equal(dayPart(12), "day");
  assert.equal(dayPart(16), "day");
  assert.equal(dayPart(17), "evening");
  assert.equal(dayPart(22), "evening");
  assert.equal(dayPart(23), "night");
  assert.equal(dayPart(4), "night");
});

test("greeting uses the account first name and a time-of-day line", () => {
  const morning = homeGreeting("Илья Петров", new Date("2026-12-29T08:15:00"));
  assert.equal(morning.title, "Доброе утро, Илья");
  assert.match(morning.subtitle, /\?$/);

  const evening = homeGreeting("Илья", new Date("2026-12-29T19:00:00"));
  assert.equal(evening.title, "Добрый вечер, Илья");

  const night = homeGreeting("  ", new Date("2026-12-29T01:00:00"));
  assert.equal(night.title, "Доброй ночи");

  const latin = homeGreeting("Ilya", new Date("2026-12-29T16:00:00"));
  assert.equal(latin.title, "Добрый день");
});
