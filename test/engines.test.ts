import assert from "node:assert/strict";
import { test } from "node:test";
import { bcp47 } from "../src/lang.ts";
import { engineOf, isOfflineVoice, localName, OFFLINE_ENGINES } from "../src/voices.ts";
import { offlineSynthesize, parseEspeakVoices, parseSayVoices } from "../src/engines.ts";
import { errorIn, translate } from "../src/i18n.ts";

test("voice ids know their engine", () => {
  assert.equal(isOfflineVoice("say:Alex"), true);
  assert.equal(isOfflineVoice("pocket:marius"), true);
  assert.equal(isOfflineVoice("sherpa:lessac"), true);
  assert.equal(isOfflineVoice("win:Microsoft David"), true);
  assert.equal(isOfflineVoice("espeak:en-us"), true);
  assert.equal(isOfflineVoice("flite:slt"), true);
  assert.equal(isOfflineVoice("custom:default"), true);
  assert.equal(isOfflineVoice("en-US-AvaNeural"), false);
  assert.equal(engineOf("say:Alex"), "say");
  assert.equal(engineOf("espeak:en-us"), "espeak");
  assert.equal(engineOf("en-US-AvaNeural"), undefined);
  assert.equal(localName("say:Alex"), "Alex");
  assert.equal(localName("espeak:en-us"), "en-us");
  assert.equal(localName("en-US-AvaNeural"), "en-US-AvaNeural");
  assert.deepEqual([...OFFLINE_ENGINES].sort(), ["custom", "espeak", "flite", "pocket", "say", "sherpa", "win"]);
});

test("parseSayVoices reads names, locales and keeps names with spaces and parentheses", () => {
  const listing = [
    "Albert              en_US    # Hello! My name is Albert.",
    "Eddy (English (US)) en_US    # Hello! My name is Eddy.",
    "Yuna                ko_KR    # 안녕하세요.",
    "not a voice line",
  ].join("\n");
  const voices = parseSayVoices(listing);
  assert.deepEqual(
    voices.map((v) => [v.ShortName, v.Locale]),
    [
      ["say:Albert", "en-US"],
      ["say:Eddy (English (US))", "en-US"],
      ["say:Yuna", "ko-KR"],
    ],
  );
});

test("parseEspeakVoices reads the id column and a display name", () => {
  const listing = [
    "Pty Language       Age/Gender VoiceName          File                 Other Languages",
    " 5  en-us           --/M      English_(America)  gmw/en-US            (en 3)",
    " 2  en-gb           --/M      English_(Great_Britain) gmw/en       (en 2)",
    " 5  cmn             --/M      Chinese_(Mandarin) sit/cmn             (zh-cmn 5)(zh 5)",
    " 5  de              --/M      German             ger/de",
  ].join("\n");
  const voices = parseEspeakVoices(listing);
  assert.deepEqual(
    voices.map((v) => [v.ShortName, v.Locale, v.FriendlyName]),
    [
      ["espeak:en-us", "en-US", "English (America)"],
      ["espeak:en-gb", "en-GB", "English (Great Britain)"],
      ["espeak:cmn", "zh", "Chinese (Mandarin)"],
      ["espeak:de", "de", "German"],
    ],
  );
});

test("sherpa lists a Piper model with only espeak-ng-data, passes only what the model has, and never takes the text for an option", async () => {
  const { mkdirSync, mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { sherpaArgs, sherpaModels } = await import("../src/engines.ts");
  const root = mkdtempSync(join(tmpdir(), "speak-to-me-sherpa-"));
  const model = (name: string, files: string[], dirs: string[] = []) => {
    mkdirSync(join(root, name));
    for (const f of ["voice.onnx", "tokens.txt", ...files]) writeFileSync(join(root, name, f), "");
    for (const d of dirs) mkdirSync(join(root, name, d));
    return join(root, name);
  };
  const piper = model("piper", [], ["espeak-ng-data"]);
  const vits = model("vits", ["lexicon.txt"]);
  model("neither", []);
  const before = process.env.SPEAK_TO_ME_SHERPA_MODELS;
  process.env.SPEAK_TO_ME_SHERPA_MODELS = root;
  try {
    assert.deepEqual(sherpaModels().map((m) => m.name).sort(), ["piper", "vits"]);
  } finally {
    if (before === undefined) delete process.env.SPEAK_TO_ME_SHERPA_MODELS;
    else process.env.SPEAK_TO_ME_SHERPA_MODELS = before;
  }
  const piperArgs = sherpaArgs(piper, "Hello.", "+0%", "out.wav");
  assert.ok(!piperArgs.some((a) => a.startsWith("--vits-lexicon=")), "no lexicon the model does not have");
  assert.ok(piperArgs.includes(`--vits-data-dir=${join(piper, "espeak-ng-data")}`));
  const vitsArgs = sherpaArgs(vits, "Hello.", "+0%", "out.wav");
  assert.ok(vitsArgs.includes(`--vits-lexicon=${join(vits, "lexicon.txt")}`));
  assert.ok(!vitsArgs.some((a) => a.startsWith("--vits-data-dir=")));
  for (const text of ["--help", "-v loud", "--output-filename=/tmp/x.wav"]) assert.ok(!sherpaArgs(vits, text, "+0%", "out.wav").at(-1)!.startsWith("-"), text);
  assert.equal(sherpaArgs(vits, "Hello.", "+0%", "out.wav").at(-1), "Hello.");
});

test("the text a custom command gets is the text as it is, whatever it holds", async () => {
  const before = process.env.SPEAK_TO_ME_TTS_CMD;
  // The test's own Node stands in for an engine: what it is given for {text} is what it writes as its audio.
  process.env.SPEAK_TO_ME_TTS_CMD = `"${process.execPath}" -e "require('node:fs').writeFileSync(process.argv[1], process.argv[2])" {out} {text}`;
  const text = "It costs $$5, then $& and $` and $'.";
  try {
    const clip = await offlineSynthesize(text, { voice: "custom:default", rate: "+0%", pitch: "+0Hz", volume: "+0%" });
    assert.equal(Buffer.from(clip.audio).toString("utf8"), text);
  } finally {
    if (before === undefined) delete process.env.SPEAK_TO_ME_TTS_CMD;
    else process.env.SPEAK_TO_ME_TTS_CMD = before;
  }
});

test("an offline engine's failure is shown in the panel's language, with the engine's own words as they are", async () => {
  const before = process.env.SPEAK_TO_ME_TTS_CMD;
  // The test's own Node stands in for an engine that fails.
  process.env.SPEAK_TO_ME_TTS_CMD = `"${process.execPath}" -e "process.stderr.write('broken');process.exit(3)"`;
  try {
    const error = await offlineSynthesize("Hello.", { voice: "custom:default", rate: "+0%", pitch: "+0Hz", volume: "+0%" }).catch((e: unknown) => e);
    assert.equal(errorIn("zh-CN", error), translate("zh-CN", "errors.engineExitedSaying", { command: process.execPath, code: "3", output: "broken" }));
  } finally {
    if (before === undefined) delete process.env.SPEAK_TO_ME_TTS_CMD;
    else process.env.SPEAK_TO_ME_TTS_CMD = before;
  }
});
