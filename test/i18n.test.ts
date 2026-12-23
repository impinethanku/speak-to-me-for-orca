import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { localeOf, translate } from "../src/i18n.ts";
import { en } from "../src/locales/en.ts";
import { zhCN } from "../src/locales/zh-CN.ts";
import { free } from "../src/keys.ts";

test("Orca's Chinese UI language is recognised, Traditional Chinese is not", () => {
  for (const tag of ["zh", "zh-CN", "zh-Hans-CN", "zh-SG", "zh-cn"]) assert.equal(localeOf(tag), "zh-CN", tag);
  for (const tag of ["en", "en-US", "ko", "zh-Hant", "zh-TW", "zh-HK", undefined, null]) assert.equal(localeOf(tag), "en", String(tag));
});

test("messages interpolate and fall back to English", () => {
  assert.equal(translate("en", "voice.previewing", { name: "Ava" }), "Previewing Ava…");
  assert.equal(translate("zh-CN", "voice.previewing", { name: "Xiaoxiao" }), "正在试听 Xiaoxiao…");
  assert.equal(translate("zh-CN", "status.stop"), "停止本条回复，并继续下一条");
  assert.equal(translate("zh-CN", "speech.from", { bot: "K" }), "来自 K。");
});

test("Chinese and English dictionaries cover the same keys", () => {
  assert.deepEqual(Object.keys(zhCN).sort(), Object.keys(en).sort());
  for (const key of Object.keys(en) as (keyof typeof en)[]) {
    assert.ok(en[key].trim(), `English ${key} is empty`);
    assert.ok(zhCN[key].trim(), `Chinese ${key} is empty`);
  }
});
test("every static panel string has a translation", () => {
  const html = readFileSync(new URL("../panel/index.html", import.meta.url), "utf8");
  const keys = [...html.matchAll(/data-i18n(?:-title|-aria-label|-placeholder)?="([^"]+)"/g)].map((match) => match[1]);
  assert.ok(keys.length > 50);
  for (const key of keys) assert.ok(key in en, `missing translation for ${key}`);
});
test("every shortcut group has a name in both languages, and the panel shows that name", () => {
  const groups = new Set([...free("win32"), ...free("darwin")].map(({ group }) => group));
  assert.equal(groups.size, 11);
  for (const group of groups) {
    const key = `shortcuts.group.${group}` as const;
    assert.ok(en[key]?.trim(), `English ${key} is missing`);
    assert.ok(zhCN[key]?.trim(), `Chinese ${key} is missing`);
  }
  const panel = readFileSync(new URL("../panel/panel.ts", import.meta.url), "utf8");
  assert.match(panel, /element\.label = t\(`shortcuts\.group\.\$\{group\}`\)/);
});
