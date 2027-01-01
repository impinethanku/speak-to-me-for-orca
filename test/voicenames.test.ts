import assert from "node:assert/strict";
import { test } from "node:test";
import { listedVoice, shownVoiceName } from "../src/voices.ts";

test("a server voice is named by what follows api:, with no empty brackets", () => {
  const server = { ShortName: "api:alloy", Locale: "", Gender: "" };
  assert.equal(shownVoiceName(server, false), "alloy");
  assert.equal(listedVoice(server, false, server.Gender), "alloy");
  // The other voices are named as before.
  const online = { ShortName: "en-US-EmmaMultilingualNeural", Locale: "en-US", Gender: "Female" };
  assert.equal(listedVoice(online, false, online.Gender), "Emma Multilingual (Female)");
  assert.equal(shownVoiceName({ ShortName: "win:Microsoft Zira Desktop", Locale: "en-US" }, true), "Zira");
  assert.equal(listedVoice({ ShortName: "say:Alex", Locale: "en-US" }, true, "English (US)"), "Alex (English (US))");
});

test("a voice with no gender or language to give shows its name without empty brackets", () => {
  assert.equal(listedVoice({ ShortName: "say:Alex", Locale: "" }, true, ""), "Alex");
});
