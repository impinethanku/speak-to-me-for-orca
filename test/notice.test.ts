import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { noticeFor } from "../src/notice.ts";

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

test("only a release with a version and its notes is shown", () => {
  const u = { version: "1.2.0", url: "https://github.com/x" };
  assert.deepEqual(noticeFor(u), u);
  for (const odd of [null, undefined, {}, "1.2.0", { version: "1.2.0" }]) assert.equal(noticeFor(odd), null);
});

test("the panel sends the setting and marks the gear until the settings have shown the version", () => {
  const panel = read("panel/panel.ts");
  assert.match(panel, /prefs: \{[^}]*updateNotice: settings\.updateNotice/);
  assert.match(panel, /renderNotice\((\w+\.)?update\)/);
  assert.match(panel, /"updateNotice"\)\.addEventListener\("change"[\s\S]{0,80}setSettings\(\{ updateNotice/);
  assert.match(panel, /newest = settings\.updateNotice \? noticeFor\(update\) : null/);
  assert.match(panel, /!\$\("view-settings"\)\.hidden && !document\.hidden\) save\("updateSeen", \(seenVersion = newest\.version\)\)/);
  assert.match(panel, /classList\.toggle\("has-update", dot\)/);
  assert.match(panel, /"open-settings"\)\.addEventListener\("click"[\s\S]{0,200}renderNotice\(newest\)/);
});

test("the release is shown first in the settings, with nothing over the panel and nothing to close", () => {
  const html = read("panel/index.html");
  assert.match(html, /id="view-settings"[\s\S]*?<\/header>\s*<div id="update" class="group update" hidden>/);
  assert.doesNotMatch(html, /close-notice/);
});
