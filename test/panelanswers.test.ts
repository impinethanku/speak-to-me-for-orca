import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

// Everything the worker reads or writes goes to a folder of its own, never the person's files.
const dir = mkdtempSync(join(tmpdir(), "speak-to-me-answers-"));
process.env.TEMP = process.env.TMP = process.env.TMPDIR = dir;
process.env.HOME = process.env.USERPROFILE = dir;
process.env.ORCA_USER_DATA_PATH = dir;
delete process.env.SPEAK_TO_ME_TTS_CMD;
delete process.env.TTS_CMD;

const { DatabaseSync } = (await import("node:sqlite" as string)) as typeof import("node:sqlite");
const { net } = await import("../src/tts.ts");
const { default: activate, deactivate } = await import("../src/worker.ts");
const { translate } = await import("../src/i18n.ts");

type Handler = (input: unknown, context: { signal: AbortSignal }) => unknown;

/**
 * Where `value` is not plain JSON, by the rule of Orca's panel bridge (`z.json()` in
 * plugin-panel-bridge.ts), or undefined when Orca passes it on. The bridge itself turns a bare
 * undefined answer into null; an undefined anywhere inside one is refused.
 */
function refused(value: unknown, at = "answer"): string | undefined {
  if (value === null || typeof value === "string" || typeof value === "boolean") return undefined;
  if (typeof value === "number") return Number.isFinite(value) ? undefined : `${at} is ${value}`;
  if (Array.isArray(value)) {
    // By index: a hole in the list counts as undefined too.
    for (let i = 0; i < value.length; i++) {
      const why = refused(value[i], `${at}[${i}]`);
      if (why) return why;
    }
    return undefined;
  }
  if (typeof value === "object" && [Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    for (const [key, inner] of Object.entries(value)) {
      const why = refused(inner, `${at}.${key}`);
      if (why) return why;
    }
    return undefined;
  }
  return `${at} is ${typeof value === "object" ? value.constructor?.name : typeof value}`;
}

const handlers = new Map<string, Handler>();
const stub = {
  panels: { handle: (name: string, handler: Handler) => void handlers.set(name, handler), post: () => {} },
  commands: { register: () => {} },
  host: { call: async () => null },
  log: () => {},
};
/** What the panel gets for a request, or the error Orca's bridge gives instead. */
async function request(name: string, input: unknown = null) {
  const output = (await handlers.get(name)!(input, { signal: new AbortController().signal })) ?? null;
  const why = refused(output);
  assert.equal(why, undefined, `${name} answered with a non-JSON value: ${why}`);
  return output;
}

const db = new DatabaseSync(join(dir, "agent-session-domain.db"));
db.exec(`CREATE TABLE agent_session_records (session_id TEXT, record_json TEXT);
  CREATE TABLE journal_chat_state (session_id TEXT, epoch TEXT, last_activity_at INTEGER, last_sequence INTEGER);
  CREATE TABLE journal_items (session_id TEXT, epoch TEXT, item_id TEXT, kind TEXT, message_role TEXT, assistant_prose INTEGER, prompt INTEGER,
    lifecycle_state TEXT, payload_json TEXT, hidden INTEGER, root INTEGER, sequence INTEGER, sequence_index INTEGER, ordinal INTEGER)`);
let n = 0;
function chat(id: string, question?: string) {
  db.prepare("INSERT INTO agent_session_records VALUES (?, ?)").run(id, JSON.stringify({ provider: "claude", conversationName: id }));
  db.prepare("INSERT INTO journal_chat_state VALUES (?, 'e', 2000, 9)").run(id);
  const row = (kind: string, role: string | null, prose: number, payload: object) =>
    db.prepare("INSERT INTO journal_items VALUES (?, 'e', ?, ?, ?, ?, ?, NULL, ?, 0, 1, ?, 0, 0)").run(id, `i${++n}`, kind, role, prose, role === "user" ? 1 : 0, JSON.stringify(payload), n);
  row("message", "user", 0, { observedAt: 1_000, body: { blocks: [{ type: "text", text: "Fold a crane" }] } });
  if (question) row("question", null, 0, { body: { question } });
  row("message", "assistant", 1, { body: { blocks: [{ type: "text", text: "Here it is." }] } });
  row("turn", null, 0, { body: { state: "completed" } });
}
chat("plain");
chat("asking", "Which paper?");
db.close();
mkdirSync(join(dir, ".orca"), { recursive: true });

// The real question about new versions is never sent from tests. The worker takes fetch and sets its timer at activate.
const realFetch = globalThis.fetch, realTimeout = globalThis.setTimeout;
const versionChecks: (() => void)[] = [];
let asked = 0;
globalThis.fetch = ((input: any, init?: any) => new URL(input instanceof Request ? input.url : input).hostname === "api.github.com" ? (asked++, Promise.resolve(new Response('{"statusVersion":1,"repos":{"impinethanku/speak-to-me-for-orca":{"state":"listed","ref":"refs/tags/impinethanku/speak-to-me-for-orca/99.0.0"}}}'))) : realFetch(input, init)) as typeof fetch;
globalThis.setTimeout = ((run: () => void, ms?: number, ...rest: unknown[]) => {
  if (ms !== 30_000) return realTimeout(run, ms, ...rest);
  // Kept and not set: this file runs longer than that, and the test below runs it itself.
  versionChecks.push(run);
  return realTimeout(() => {}, 0);
}) as typeof setTimeout;
mkdirSync(join(dir, "speak-to-me"), { recursive: true });
writeFileSync(join(dir, "speak-to-me", "update.json"), JSON.stringify({ checkedAt: 0, tag: "" }));
await activate(stub as never);
globalThis.setTimeout = realTimeout;
after(() => deactivate());

test("the check refuses what Orca's bridge refuses", () => {
  for (const bad of [{ a: undefined }, [undefined], [, 1], { a: () => {} }, NaN, Infinity, 1n, Symbol("s"), new Date(0), new Map()]) assert.ok(refused(bad), String(typeof bad));
  assert.equal(refused({ a: [1, "x", null, true, { b: {} }] }), undefined);
});

test("a chat reply without a question reaches the panel", async () => {
  const [reply] = (await request("replies", { conversationId: "chat:plain" })) as Record<string, unknown>[];
  assert.equal(reply.answer, "Here it is.");
  assert.ok(!("interrupts" in reply) && !("interruptIds" in reply));
});

test("a chat reply with a question keeps it", async () => {
  const [reply] = (await request("replies", { conversationId: "chat:asking" })) as { interrupts: string[]; interruptIds: string[] }[];
  assert.deepEqual(reply.interrupts, ["Which paper?"]);
  assert.equal(reply.interruptIds.length, 1);
});

test("every other panel request is answered with plain JSON", async (t) => {
  const server = createServer((_req, res) => res.end(new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2])));
  await new Promise<void>((r) => server.listen(0, r));
  t.after(() => server.close());
  const url = `http://localhost:${(server.address() as { port: number }).port}`;
  const realFetch = net.fetch;
  // A voice without a gender: its field is there but undefined.
  net.fetch = (async () => Response.json([{ ShortName: "en-US-AvaNeural", Locale: "en-US" }])) as typeof net.fetch;
  t.after(() => void (net.fetch = realFetch));
  const inputs: Record<string, unknown> = {
    speak: { text: "hello", voice: "api:alloy", rate: "+0%", pitch: "+0Hz", volume: "+0%", server: { url, voice: "alloy" } },
    voices: null,
    conversations: { force: true },
    replies: { conversationId: "chat:plain" },
    setMuted: { muted: false },
    playing: {},
    bots: null,
    shortcuts: null,
    setShortcut: { command: "skip", key: "" },
    pulse: { conversationId: "chat:plain" },
  };
  assert.deepEqual([...handlers.keys()].sort(), Object.keys(inputs).sort(), "a new handler needs an input here");
  for (const [name, input] of Object.entries(inputs)) await t.test(name, async () => void (await request(name, input)));
});

test("an error meant for the person reaches the panel in its language", async () => {
  await request("setMuted", { muted: true }); // nothing is read aloud meanwhile
  const prefs = { autoRead: true, wanted: "current", include: "answer", notes: true, rules: {}, voice: "en-US-AvaNeural", rate: "+0%", pitch: "+0Hz", volume: "+0%", locale: "zh-CN" };
  await request("pulse", { conversationId: "chat:plain", prefs });
  // A custom offline voice with no command set: the engine's own error, through the panel's request.
  const speak = handlers.get("speak")!({ text: "hello", voice: "custom:default", rate: "+0%", pitch: "+0Hz", volume: "+0%" }, { signal: new AbortController().signal });
  await assert.rejects(Promise.resolve(speak), { message: translate("zh-CN", "errors.customCommandMissing") });
  // Any other error goes as it is.
  await assert.rejects(Promise.resolve(handlers.get("replies")!({}, { signal: new AbortController().signal })), { message: "conversationId is required" });
});

test("the new version notice is asked after the start, comes with the pulse, and goes with the setting", async () => {
  const pulse = async (updateNotice: boolean) => ((await request("pulse", { visible: false, prefs: { updateNotice } })) as { update: { version: string } | null }).update;
  assert.equal(await pulse(true), null);
  assert.equal(asked, 0);
  assert.equal(versionChecks.length, 1);
  versionChecks[0]!();
  for (let i = 0; i < 50 && !(await pulse(true)); i++) await new Promise((done) => setTimeout(done, 20));
  assert.equal((await pulse(true))?.version, "99.0.0");
  assert.equal(await pulse(false), null);
});
