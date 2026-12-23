import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { genderName, localeOf, sampleFor, sampleKeyFor, translate } from "../src/i18n.ts";
import { en } from "../src/locales/en.ts";
import { zhCN } from "../src/locales/zh-CN.ts";
import { free, label } from "../src/keys.ts";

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
test("the panel's English text before translation matches the English dictionary", () => {
  const html = readFileSync(new URL("../panel/index.html", import.meta.url), "utf8");
  const attr = (tag: string, name: string) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];
  let checked = 0;
  for (const match of html.matchAll(/<(\w+)\s[^>]*>/g)) {
    const [tag, name] = match;
    for (const [keyAttr, shown] of [["data-i18n-title", "title"], ["data-i18n-aria-label", "aria-label"], ["data-i18n-placeholder", "placeholder"]]) {
      const key = attr(tag, keyAttr) as keyof typeof en | undefined;
      if (!key) continue;
      assert.equal(attr(tag, shown), en[key], `${shown} of ${key}`);
      checked++;
    }
    const key = attr(tag, "data-i18n") as keyof typeof en | undefined;
    if (!key) continue;
    const rest = html.slice(match.index + tag.length);
    const text = rest.slice(0, rest.indexOf(`</${name}>`)).replace(/<br \/>/g, "\n");
    assert.equal(text, en[key], `text of ${key}`);
    checked++;
  }
  assert.ok(checked > 70);
});
test("every title, label and hint in the panel has a translation, apart from addresses and names", () => {
  const html = readFileSync(new URL("../panel/index.html", import.meta.url), "utf8");
  const fixed = new Set(["http://localhost:8080", "tts-1", "alloy", "https://github.com/impinethanku/speak-to-me-for-orca"]);
  for (const [tag] of html.matchAll(/<\w+\s[^>]*>/g)) {
    for (const [, name, value] of tag.matchAll(/\s(title|aria-label|placeholder)="([^"]*)"/g)) {
      if (!fixed.has(value)) assert.match(tag, new RegExp(`\\sdata-i18n-${name}="`), `${name} "${value}" has no translation`);
    }
  }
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

test("a key pressed twice reads in the panel's language, and the shortcut lists pass it on", () => {
  assert.equal(label("DoubleTap+Ctrl", "darwin", "zh-CN"), "Control 按两次");
  assert.equal(label("DoubleTap+Ctrl", "darwin"), "Control twice");
  const panel = readFileSync(new URL("../panel/panel.ts", import.meta.url), "utf8");
  assert.match(panel, /new Option\(keyLabel\(key, platform, locale\), key\)/);
});

test("a voice's gender reads in the panel's language, and any other value as it is", () => {
  assert.deepEqual(["Female", "Male", "", "Neutral"].map((gender) => genderName("en", gender)), ["Female", "Male", "", "Neutral"]);
  assert.deepEqual(["Female", "Male", "", "Neutral"].map((gender) => genderName("zh-CN", gender)), ["女", "男", "", "Neutral"]);
  const panel = readFileSync(new URL("../panel/panel.ts", import.meta.url), "utf8");
  assert.doesNotMatch(panel, /: v\.Gender\)|\$\{v\.Gender\}/);
  assert.equal(panel.match(/genderName\(locale, v\.Gender\)/g)?.length, 2);
});

test("the voice preview speaks the voice's language, not the panel's", () => {
  assert.equal(sampleKeyFor("zh-CN"), "voice.sampleZh");
  assert.equal(sampleKeyFor("zh-TW"), "voice.sampleZh");
  assert.equal(sampleKeyFor("en-US"), "voice.sampleEn");
  assert.equal(sampleKeyFor(undefined), "voice.sampleEn");
  assert.equal(translate("zh-CN", sampleKeyFor("en-US"), { name: "Ava" }), "Hi, I'm Ava. This is how I'll sound reading your replies.");
  assert.equal(translate("en", sampleKeyFor("zh-CN"), { name: "Xiaoxiao" }), "你好，我是 Xiaoxiao。这是我朗读回复时的声音。");
});

test("the panel's new messages read as before in English", () => {
  assert.equal(translate("en", "replies.upNext", { list: "A; B" }), "Up next: A; B");
  assert.equal(translate("en", "voice.serverAsking"), "Asking the server…");
  assert.equal(translate("en", "voice.serverAnswered", { seconds: "1.2" }), "The server answered in 1.2 s; it is playing now.");
  assert.equal(translate("en", "voice.serverFailed", { error: "timeout" }), "The server voice failed: timeout");
});

test("the English shortcut groups and word boxes read as in 1.5.1", () => {
  assert.equal(translate("en", "shortcuts.group.altLetter"), "Alt and a letter (not with Korean typing on)");
  assert.equal(translate("en", "shortcuts.group.controlLetter"), "Control and a letter (not with Korean typing on)");
  assert.equal(translate("en", "quiet.addWords"), "Add a word or phrase…");
});

test("the voice preview is said in one language, also for a voice with no name to give", () => {
  // A server voice or another voice not in the list: an English sentence says "your voice" in English.
  assert.equal(sampleFor(undefined), "Hi, I'm your voice. This is how I'll sound reading your replies.");
  assert.equal(sampleFor("zh-CN"), "你好，我是 你的语音。这是我朗读回复时的声音。");
  assert.equal(sampleFor("zh-CN", "Xiaoxiao"), "你好，我是 Xiaoxiao。这是我朗读回复时的声音。");
  assert.equal(sampleFor("en-US", "Ava"), "Hi, I'm Ava. This is how I'll sound reading your replies.");
});
