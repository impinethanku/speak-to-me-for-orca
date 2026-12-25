import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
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

/** renderNotice() of panel.ts as written, run on stand-ins for the elements it touches. */
function panel({ open = false, hidden = false, updateNotice = true, stored = null as string | null } = {}) {
  const source = read("panel/panel.ts");
  const code = source.slice(source.indexOf("let newest: Update"), source.indexOf('$("whats-new").hidden'));
  const classes = new Set<string>(), attributes: Record<string, string> = {}, saved: string[] = [];
  const els: Record<string, any> = {
    update: { hidden: true }, "update-name": { textContent: "" }, "view-settings": { hidden: !open },
    "open-settings": { title: "", setAttribute: (name: string, value: string) => void (attributes[name] = value),
      classList: { toggle: (name: string, on: boolean) => void (on ? classes.add(name) : classes.delete(name)) } },
  };
  const t = (key: string, values?: { version: string }) => (values ? `${key} ${values.version}` : key);
  const show = new Function("$", "settings", "noticeFor", "load", "save", "t", "document", `${stripTypeScriptTypes(code)}; return renderNotice;`)(
    (id: string) => els[id], { updateNotice }, noticeFor, () => stored, (_: string, value: string) => void saved.push(value), t, { hidden });
  show({ version: "1.2.0", url: "https://github.com/x" });
  return { card: !els.update.hidden, name: els["update-name"].textContent, dot: classes.has("has-update"), title: els["open-settings"].title, label: attributes["aria-label"], saved };
}

test("a release fills the top of the settings, and marks the gear until the settings have been open on a screen", () => {
  const label = "update.settings 1.2.0";
  const marked = { card: true, name: "update.new 1.2.0", dot: true, title: label, label, saved: [] };
  const plain = { ...marked, dot: false, title: "settings.title", label: "settings.title" };
  assert.deepEqual(panel(), marked);
  assert.deepEqual(panel({ open: true, hidden: true }), marked);
  assert.deepEqual(panel({ open: true }), { ...plain, saved: ["1.2.0"] });
  assert.deepEqual(panel({ stored: "1.2.0" }), plain);
  assert.deepEqual(panel({ updateNotice: false }), { ...plain, card: false, name: "" });
});
