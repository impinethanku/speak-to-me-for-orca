import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { ago } from "../src/ago.ts";

const now = Date.parse("2026-12-23T12:00:00Z");
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const times = (locale: string) => [-MIN, -2 * MIN, -3 * HOUR, -DAY, -2 * DAY].map((back) => ago(locale, now + back, "just now", now));

test("English reply times read as before", () => {
  assert.deepEqual(times("en"), ["1 min. ago", "2 min. ago", "3 hr. ago", "yesterday", "2 days ago"]);
  assert.equal(ago("en", now - 30_000, "just now", now), "just now");
  assert.equal(ago("en", now - 44_000, "just now", now), "just now");
  assert.equal(ago("en", now - 45_000, "just now", now), "1 min. ago");
  assert.equal(ago("en", now - 89 * MIN, "just now", now), "1 hr. ago");
  assert.equal(ago("en", 0, "just now", now), "");
});

test("reply times follow the panel's language", () => {
  const [one, two, three, yesterday] = times("zh-CN");
  assert.match(one, /^1\s?分钟前$/);
  assert.match(two, /^2\s?分钟前$/);
  assert.match(three, /^3\s?小时前$/);
  assert.equal(yesterday, "昨天");
  assert.equal(ago("zh-CN", now - 10_000, "刚刚", now), "刚刚");
});

test("a language with no translation file still gets its own reply times", () => {
  assert.match(times("ko")[1], /^2\s?분 전$/);
  assert.match(times("ko")[2], /^3\s?시간 전$/);
});

test("the panel passes its own language to the reply times", () => {
  const panel = readFileSync(new URL("../panel/panel.ts", import.meta.url), "utf8");
  assert.match(panel, /agoIn\(locale, /);
  assert.doesNotMatch(panel, /RelativeTimeFormat\("en"/);
});
