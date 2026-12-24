import assert from "node:assert/strict";
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

// The settings file holds the TTS server's key. Windows has no owner-only file modes to check.
const posix = { skip: process.platform === "win32" && "Windows has no owner-only file modes" };
const prefs = (voice: string) => ({ autoRead: true, wanted: "current", include: "answer", rules: {}, voice, rate: "+0%", pitch: "+0Hz", volume: "+0%", apiTts: { url: "http://localhost:8080", key: "secret" } }) as never;

/** A copy of the module that keeps its settings in a data folder of its own. */
async function fresh(name: string, prepare: (file: string) => void = () => {}) {
  const folder = mkdtempSync(join(tmpdir(), "speak-to-me-prefs-"));
  const file = join(folder, "speak-to-me", "prefs.json");
  mkdirSync(dirname(file), { recursive: true });
  prepare(file);
  // The temp folder is pointed here too, so the copy left there by an older version is this test's own.
  process.env.TEMP = process.env.TMP = process.env.TMPDIR = process.env.ORCA_USER_DATA_PATH = folder;
  const background = (await import(`../src/background.ts?${name}`)) as typeof import("../src/background.ts");
  let loaded: { voice?: string } | undefined;
  background.watchPrefs((p) => (loaded = p));
  return { background, file, loaded };
}

const mode = (file: string) => statSync(file).mode & 0o777;

test("a new settings file can be read by its owner only", posix, async () => {
  const { background, file } = await fresh("new");
  background.panelPulse(false, prefs("en-US-AvaNeural"));
  assert.equal(JSON.parse(readFileSync(file, "utf8")).voice, "en-US-AvaNeural");
  assert.equal(mode(file), 0o600);
});

test("a settings file left readable by everyone is kept, and then kept to its owner", posix, async () => {
  const { background, file, loaded } = await fresh("open", (file) => {
    writeFileSync(file, JSON.stringify(prefs("en-GB-SoniaNeural")));
    chmodSync(file, 0o644);
  });
  assert.equal(loaded?.voice, "en-GB-SoniaNeural", "the saved settings are still there");
  background.panelPulse(false, prefs("en-US-AvaNeural"));
  assert.equal(JSON.parse(readFileSync(file, "utf8")).voice, "en-US-AvaNeural");
  assert.equal(mode(file), 0o600);
});

test("a link in place of the settings file is neither read nor written through", posix, async () => {
  const target = join(mkdtempSync(join(tmpdir(), "speak-to-me-elsewhere-")), "planted.json");
  const planted = JSON.stringify(prefs("planted-voice"));
  writeFileSync(target, planted);
  const { background, file, loaded } = await fresh("link", (file) => symlinkSync(target, file));
  assert.equal(loaded, undefined, "settings behind a link are not loaded");
  background.panelPulse(false, prefs("en-US-AvaNeural"));
  assert.equal(readFileSync(target, "utf8"), planted, "nothing is written where the link points");
  assert.ok(lstatSync(file).isSymbolicLink());
});

test("settings left in the temp folder are moved to the data folder once", async () => {
  const oldFolder = mkdtempSync(join(tmpdir(), "speak-to-me-oldprefs-"));
  const old = join(oldFolder, "speak-to-me-prefs.json");
  writeFileSync(old, JSON.stringify(prefs("en-GB-SoniaNeural")));
  process.env.TEMP = process.env.TMP = process.env.TMPDIR = oldFolder;
  const data = mkdtempSync(join(tmpdir(), "speak-to-me-data-"));
  process.env.ORCA_USER_DATA_PATH = data;
  const background = (await import(`../src/background.ts?adopt`)) as typeof import("../src/background.ts");
  let loaded: { voice?: string } | undefined;
  background.watchPrefs((p) => (loaded = p));
  assert.equal(loaded?.voice, "en-GB-SoniaNeural", "the old settings are read from their new place");
  const file = join(data, "speak-to-me", "prefs.json");
  assert.equal(JSON.parse(readFileSync(file, "utf8")).voice, "en-GB-SoniaNeural");
  assert.ok(!existsSync(old), "the copy in the temp folder is removed");
});

test("a hard link to one of this user's files in place of the settings file is neither read nor written", posix, async () => {
  const target = join(mkdtempSync(join(tmpdir(), "speak-to-me-mine-")), "my-own.json");
  const mine = JSON.stringify(prefs("my-own-voice"));
  writeFileSync(target, mine);
  const { background, loaded } = await fresh("hardlink", (file) => linkSync(target, file));
  assert.equal(loaded, undefined, "settings behind a second link are not loaded");
  background.panelPulse(false, prefs("en-US-AvaNeural"));
  assert.equal(readFileSync(target, "utf8"), mine, "the linked file is not overwritten");
});
