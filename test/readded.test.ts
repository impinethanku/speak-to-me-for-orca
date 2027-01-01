import assert from "node:assert/strict";
import child_process from "node:child_process";
import { mkdtempSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, mock, test } from "node:test";
import { promisify } from "node:util";
import type { RemoteRead } from "../src/sources/remote.ts";

// The worker as Orca starts it. Its files go to a folder of their own, and a stand-in answers for the Orca CLI.
process.env.TEMP = process.env.TMP = process.env.TMPDIR = mkdtempSync(join(tmpdir(), "speak-to-me-readded-"));
process.env.HOME = process.env.USERPROFILE = process.env.ORCA_USER_DATA_PATH = process.env.TEMP;
process.env.ORCA_CLI_COMMAND = "orca-stand-in";

/** What the server holds: one chat, and what was said in it. */
let updatedAt = 1;
let entries: RemoteRead["entries"] = [];
const say = (revision: number, answers: string[]) => {
  updatedAt = revision;
  entries = answers.flatMap((text) => [{ kind: "message", role: "user", text: `Before "${text}"?` }, { kind: "message", role: "assistant", text }]);
};
const realExecFile = child_process.execFile;
child_process.execFile = Object.assign(() => { throw new Error("unused"); }, {
  [promisify.custom]: async (_exe: string, [, what]: string[]) => {
    const result = what === "list" ? { agents: [{ orcaSessionId: "s", kind: "chat", agent: "codex", state: "done", title: "Remote bot", updatedAt }] } : { state: "done", entries };
    return { stdout: JSON.stringify({ ok: true, result }), stderr: "" };
  },
}) as never;
syncBuiltinESMExports();

const { default: activate, deactivate } = await import("../src/worker.ts");

const handlers = new Map<string, (input: unknown, context: unknown) => Promise<unknown>>();
say(1, ["Old."]);
mock.timers.enable({ apis: ["setInterval", "Date"], now: 200_000_000 });
/** What is read aloud: the text sent to a GPT-SoVITS server that never answers. */
const spoken: string[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = ((_url: unknown, init?: RequestInit) => (spoken.push((JSON.parse(String(init!.body)) as { text: string }).text), new Promise((_, reject) => init!.signal!.addEventListener("abort", () => reject(new Error("stopped")))))) as typeof fetch;
await activate({
  panels: { handle: (name: string, handler: never) => void handlers.set(name, handler), post: () => {} },
  commands: { register: (name: string, run: never) => void handlers.set(name, run) },
  host: { call: async () => null },
  log: () => {},
} as never);
after(() => {
  deactivate();
  mock.timers.reset();
  globalThis.fetch = realFetch;
  child_process.execFile = realExecFile;
  syncBuiltinESMExports();
});

const ask = (name: string, input: unknown) => handlers.get(name)!(input, { signal: new AbortController().signal });
/** Until the worker has nothing left to do: it also looks for terminal sessions on the disk, which takes as long as it takes. */
const settle = async () => {
  for (let quiet = 0; quiet < 50; quiet = process.getActiveResourcesInfo().some((name) => name.startsWith("FSReq")) ? 0 : quiet + 1) await new Promise((resolve) => setImmediate(resolve));
};
let second = 0;
let behind = 0;
/** `late`: how many milliseconds after its second the reader gets to its work, as on a busy computer. The next second is on time again. */
const run = async (seconds: number, late = 0) => {
  for (let i = 0; i < seconds; i++) {
    second++;
    mock.timers.tick(1_000 - behind);
    if (late) mock.timers.tick(late);
    behind = late;
    await settle();
  }
};
/** The reader takes a new list of chats in its first second and every sixth after that. */
const untilNewList = () => run(6 - ((second + 5) % 6));

/** The panel's settings change, and it asks for the list of chats. */
const servers = async (remoteEnvironments: string[]) => {
  const prefs = {
    autoRead: true, wanted: "chat:other", include: "answer", notes: true, rules: {}, voice: "gptsovits:default", rate: "+0%", pitch: "+0Hz", volume: "+0%", anywhere: false,
    gptsovits: { url: "http://127.0.0.1:9", refAudioPath: "ref.wav", promptText: "Ref.", promptLang: "en", textLang: "en", mediaType: "ogg" }, remoteEnvironments,
  };
  await ask("pulse", { visible: false, prefs });
  await ask("conversations", { force: true });
  await settle();
};
const stopReading = () => void handlers.get("speakToMe.skip")!(undefined, undefined);

/**
 * The server is taken out of the settings and added again at once, while the reader keeps its list of chats:
 * right after a new list, so the old one is used for five more seconds, or right before one.
 */
let round = 0;
for (const [when, wait] of [["with the old list of chats still in use", 0], ["with a new list of chats", 4]] as const)
  for (const meanwhile of [false, true])
    test(`a server taken out and added again, ${when}: ${meanwhile ? "what it said meanwhile" : "its last answer"} is not read, and its next answer is`, async () => {
      const rev = ++round * 10;
      const said = [`Known ${round}.`];
      say(rev, said);
      await servers([]);
      await untilNewList();
      await servers(["A"]);
      await untilNewList();
      await run(10);
      await untilNewList();
      stopReading();
      spoken.length = 0;
      await run(wait);
      if (meanwhile) said.push(`Meanwhile ${round}.`), say(rev + 1, said);
      await servers([]);
      if (!meanwhile) await run(1); // the reader sees the chat gone, or nothing about it would have changed
      await servers(["A"]);
      // The chat is read again in the first second and its reply taken in the next, which is a little late:
      // three seconds later the reply has waited long enough and that read of the chat still counts.
      await run(1);
      await run(1, 10);
      await run(18);
      assert.deepEqual(spoken, []);
      say(rev + 2, [...said, `Next ${round}.`]);
      await run(20);
      assert.deepEqual(spoken, [`From Remote bot. Next ${round}.`]);
    });

test("what the panel lists and the shortcut reads of a paired server's chat leaves NO_REPLY out", async () => {
  await servers(["A"]);
  say(1_000, ["Real answer.", "NO_REPLY"]);
  await untilNewList();
  await run(12);
  const replies = (await ask("replies", { conversationId: "remote:A:s" })) as { answer: string }[];
  assert.deepEqual(replies.map((r) => r.answer), ["Real answer."]);
});
