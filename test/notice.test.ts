import assert from "node:assert/strict";
import { test } from "node:test";
import { noticeFor } from "../src/notice.ts";

test("a newer release shows until its own notice is closed; a later one shows again", () => {
  const u = { version: "1.2.0", url: "https://github.com/x" };
  assert.deepEqual(noticeFor(u, null), u);
  assert.equal(noticeFor(u, "1.2.0"), null);
  assert.deepEqual(noticeFor(u, "1.1.0"), u);
  for (const odd of [null, undefined, {}, "1.2.0"]) assert.equal(noticeFor(odd, null), null);
});
