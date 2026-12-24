import assert from "node:assert/strict";
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

// Read once: each test points TEMP at its own folder, and folders made in one another get too long for Windows.
const TEMP = tmpdir();

// The settings file holds the TTS server's key. Windows has no owner-only file modes to check.
const posix = { skip: process.platform === "win32" && "Windows has no owner-only file modes" };
const prefs = (voice: string) => ({ autoRead: true, wanted: "current", include: "answer", rules: {}, voice, rate: "+0%", pitch: "+0Hz", volume: "+0%", apiTts: { url: "http://localhost:8080", key: "secret" } }) as never;

/** A copy of the module that keeps its settings in a data folder of its own. */
async function fresh(name: string, prepare: (file: string) => void = () => {}) {
  const folder = mkdtempSync(join(TEMP, "speak-to-me-prefs-"));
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
  const target = join(mkdtempSync(join(TEMP, "speak-to-me-elsewhere-")), "planted.json");
  const planted = JSON.stringify(prefs("planted-voice"));
  writeFileSync(target, planted);
  const { background, file, loaded } = await fresh("link", (file) => symlinkSync(target, file));
  assert.equal(loaded, undefined, "settings behind a link are not loaded");
  background.panelPulse(false, prefs("en-US-AvaNeural"));
  assert.equal(readFileSync(target, "utf8"), planted, "nothing is written where the link points");
  assert.ok(lstatSync(file).isSymbolicLink());
});

test("settings left in the temp folder are moved to the data folder once", async () => {
  const oldFolder = mkdtempSync(join(TEMP, "speak-to-me-oldprefs-"));
  const old = join(oldFolder, "speak-to-me-prefs.json");
  writeFileSync(old, JSON.stringify(prefs("en-GB-SoniaNeural")));
  process.env.TEMP = process.env.TMP = process.env.TMPDIR = oldFolder;
  const data = mkdtempSync(join(TEMP, "speak-to-me-data-"));
  process.env.ORCA_USER_DATA_PATH = data;
  const background = (await import(`../src/background.ts?${"adopt"}`)) as typeof import("../src/background.ts");
  let loaded: { voice?: string } | undefined;
  background.watchPrefs((p) => (loaded = p));
  assert.equal(loaded?.voice, "en-GB-SoniaNeural", "the old settings are read from their new place");
  const file = join(data, "speak-to-me", "prefs.json");
  assert.equal(JSON.parse(readFileSync(file, "utf8")).voice, "en-GB-SoniaNeural");
  assert.ok(!existsSync(old), "the copy in the temp folder is removed");
});

test("a hard link to one of this user's files in place of the settings file is neither read nor written", posix, async () => {
  const target = join(mkdtempSync(join(TEMP, "speak-to-me-mine-")), "my-own.json");
  const mine = JSON.stringify(prefs("my-own-voice"));
  writeFileSync(target, mine);
  const { background, loaded } = await fresh("hardlink", (file) => linkSync(target, file));
  assert.equal(loaded, undefined, "settings behind a second link are not loaded");
  background.panelPulse(false, prefs("en-US-AvaNeural"));
  assert.equal(readFileSync(target, "utf8"), mine, "the linked file is not overwritten");
});

/** An empty data folder, which is the temp folder too, and where each file is in it. */
function folders() {
  const folder = mkdtempSync(join(TEMP, "speak-to-me-move-"));
  return {
    folder,
    oldPrefs: join(folder, "speak-to-me-prefs.json"),
    oldMute: join(folder, "speak-to-me-muted.json"),
    newPrefs: join(folder, "speak-to-me", "prefs.json"),
    newMute: join(folder, "speak-to-me", "muted.json"),
  };
}

/** The plugin starting again on that folder. */
let starts = 0;
async function start(folder: string) {
  process.env.TEMP = process.env.TMP = process.env.TMPDIR = process.env.ORCA_USER_DATA_PATH = folder;
  const background = (await import(`../src/background.ts?${`start${++starts}`}`)) as typeof import("../src/background.ts");
  let loaded: { voice?: string } | undefined;
  background.watchPrefs((p) => (loaded = p));
  return { background, loaded };
}

function put(file: string, text: string, daysAgo = 0) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  const at = new Date(Date.now() - daysAgo * 86_400_000);
  utimesSync(file, at, at);
}
const saved = (voice: string) => JSON.stringify(prefs(voice));

test("reading turned off before any settings were saved stays off after a restart", async () => {
  const { folder } = folders();
  await (await start(folder)).background.setMuted(true);
  assert.equal((await start(folder)).background.isMuted(), true);
});

test("a mute switch left in the temp folder is moved to the data folder", async () => {
  const { folder, oldMute, newMute } = folders();
  put(oldMute, "true");
  assert.equal((await start(folder)).background.isMuted(), true);
  assert.ok(existsSync(newMute));
  assert.ok(!existsSync(oldMute));
});

for (const [what, text] of [["empty", ""], ["half written", "tr"]] as const)
  test(`a mute switch left ${what} in the temp folder still keeps reading off`, async () => {
    const { folder, oldMute, newMute } = folders();
    put(oldMute, text);
    assert.equal((await start(folder)).background.isMuted(), true);
    assert.ok(existsSync(newMute));
    assert.ok(!existsSync(oldMute));
    assert.equal((await start(folder)).background.isMuted(), true);
  });

test("a mute switch left in both places does not come back once reading is turned on", async () => {
  const { folder, oldMute, newMute } = folders();
  put(newMute, "true");
  put(oldMute, "true");
  const { background } = await start(folder);
  assert.ok(!existsSync(oldMute));
  await background.setMuted(false);
  assert.equal((await start(folder)).background.isMuted(), false);
});

for (const [what, oldAge, newAge, voice] of [
  ["written after the new file replace it", 0, 1, "old-place"],
  ["older than the new file are dropped", 1, 0, "new-place"],
] as const)
  test(`settings in the temp folder ${what}, and the key is not left there`, async () => {
    const { folder, oldPrefs, newPrefs } = folders();
    put(oldPrefs, saved("old-place"), oldAge);
    put(newPrefs, saved("new-place"), newAge);
    const { loaded } = await start(folder);
    assert.equal(loaded?.voice, voice);
    assert.equal(JSON.parse(readFileSync(newPrefs, "utf8")).voice, voice);
    assert.ok(!existsSync(oldPrefs));
  });

for (const [what, text] of [["empty", ""], ["half written", '{"voice":']] as const)
  test(`a new settings file left ${what} by a move that was cut off does not stop the move`, async () => {
    const { folder, oldPrefs, newPrefs } = folders();
    put(oldPrefs, saved("old-place"), 1);
    put(newPrefs, text);
    assert.equal((await start(folder)).loaded?.voice, "old-place");
    assert.ok(!existsSync(oldPrefs));
  });

test("a link in place of the new file keeps the copy in the temp folder and is not written through", posix, async () => {
  const { folder, oldPrefs, newPrefs } = folders();
  const target = join(mkdtempSync(join(TEMP, "speak-to-me-elsewhere-")), "planted.json");
  put(target, saved("planted-voice"), 1);
  put(oldPrefs, saved("old-place"));
  mkdirSync(dirname(newPrefs), { recursive: true });
  symlinkSync(target, newPrefs);
  assert.equal((await start(folder)).loaded?.voice, "old-place");
  assert.equal(readFileSync(target, "utf8"), saved("planted-voice"));
  assert.ok(existsSync(oldPrefs));
});

// A file where the data folder should be: nothing can be written there.
test("when the move fails, what is in the temp folder is still used", async () => {
  const { folder, oldPrefs, oldMute, newPrefs } = folders();
  writeFileSync(dirname(newPrefs), "");
  put(oldPrefs, saved("old-place"));
  put(oldMute, "true");
  const { background, loaded } = await start(folder);
  assert.equal(loaded?.voice, "old-place");
  assert.equal(background.isMuted(), true);
  assert.ok(existsSync(oldPrefs) && existsSync(oldMute));
});

test("newer settings in the temp folder are used when they cannot be written over the older ones", async () => {
  const { folder, oldPrefs, newPrefs } = folders();
  put(oldPrefs, saved("old-place"));
  put(newPrefs, saved("new-place"), 1);
  chmodSync(newPrefs, 0o400);
  try {
    assert.equal((await start(folder)).loaded?.voice, "old-place");
    assert.ok(existsSync(oldPrefs));
  } finally {
    chmodSync(newPrefs, 0o600);
  }
});

test("turning reading on also removes a mute switch still left in the temp folder", async () => {
  const { folder, oldMute, newMute } = folders();
  put(newMute, "true");
  const { background } = await start(folder);
  // As if it could not be removed when the plugin started.
  put(oldMute, "true");
  await background.setMuted(false);
  assert.ok(!existsSync(oldMute));
  assert.equal((await start(folder)).background.isMuted(), false);
});

test("turning reading on leaves a link in the temp folder alone", posix, async () => {
  const { folder, oldMute, newMute } = folders();
  put(newMute, "true");
  const { background } = await start(folder);
  const target = join(mkdtempSync(join(TEMP, "speak-to-me-elsewhere-")), "planted.json");
  put(target, "true");
  symlinkSync(target, oldMute);
  await background.setMuted(false);
  assert.ok(lstatSync(oldMute).isSymbolicLink());
  assert.ok(existsSync(target));
});

test("a link in place of the old file is neither moved nor removed", posix, async () => {
  const { folder, oldPrefs, newPrefs } = folders();
  const target = join(mkdtempSync(join(TEMP, "speak-to-me-elsewhere-")), "planted.json");
  put(target, saved("planted-voice"));
  put(newPrefs, saved("new-place"), 1);
  symlinkSync(target, oldPrefs);
  assert.equal((await start(folder)).loaded?.voice, "new-place");
  assert.ok(lstatSync(oldPrefs).isSymbolicLink());
});
