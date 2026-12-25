import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { noticeFor, showNotice } from "../src/notice.ts";

test("a newer release shows until its own notice is closed; a later one shows again", () => {
  const u = { version: "1.2.0", url: "https://github.com/x" };
  assert.deepEqual(noticeFor(u, null), u);
  assert.equal(noticeFor(u, "1.2.0"), null);
  assert.deepEqual(noticeFor(u, "1.1.0"), u);
  for (const odd of [null, undefined, {}, "1.2.0"]) assert.equal(noticeFor(odd, null), null);
});

test("the notice area is written only when it changes", () => {
  let writes = 0;
  const box = new Proxy({ hidden: true }, { set: (o, k, v) => (writes++, Reflect.set(o, k, v)) });
  const name = new Proxy({ textContent: "" as string | null }, { set: (o, k, v) => (writes++, Reflect.set(o, k, v)) });
  showNotice(box, name, "New version 2.0.0");
  showNotice(box, name, "New version 2.0.0");
  assert.equal(writes, 2);
  showNotice(box, name, null);
  showNotice(box, name, null);
  assert.equal(writes, 3);
  assert.equal(box.hidden, true);
});

test("the panel sends the setting, shows what the pulse brings, and keeps a closed notice closed", () => {
  const panel = readFileSync(new URL("../panel/panel.ts", import.meta.url), "utf8");
  assert.match(panel, /prefs: \{[^}]*updateNotice: settings\.updateNotice/);
  assert.match(panel, /renderNotice\((\w+\.)?update\)/);
  assert.match(panel, /"updateNotice"\)\.addEventListener\("change"[\s\S]{0,80}setSettings\(\{ updateNotice/);
  assert.match(panel, /"close-notice"\)\.addEventListener[\s\S]{0,80}save\("updateClosed", \(closedVersion = newest\.version\)\)/);
});
