import assert from "node:assert/strict";
import { readFileSync, appendFileSync, mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { conversations, replies } from "../src/sources/transcripts.ts";

const home = mkdtempSync(join(tmpdir(), "speak-to-me-transcripts-"));
process.env.CLAUDE_CONFIG_DIR = join(home, "claude");
process.env.CODEX_HOME = join(home, "codex");
const sessions = join(home, "codex", "sessions", "2026", "12", "14");
const projects = join(home, "claude", "projects", "app");
mkdirSync(sessions, { recursive: true });
mkdirSync(projects, { recursive: true });
const lines = (...all: object[]) => all.map((l) => `${JSON.stringify(l)}\n`).join("");
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

test("a long Codex transcript keeps its folder and its replies' ids as it grows", async () => {
  const at = (s: number) => new Date(Date.UTC(2026, 11, 14, 0, 0, s)).toISOString();
  const turn = (s: number, size = 0) => [
    { type: "event_msg", timestamp: at(s), payload: { type: "user_message", message: `Question ${s}` } },
    { type: "response_item", timestamp: at(s), payload: { type: "function_call", arguments: "x".repeat(size) } },
    { type: "event_msg", timestamp: at(s), payload: { type: "agent_message", message: `Answer ${s}` } },
    { type: "event_msg", timestamp: at(s), payload: { type: "task_complete" } },
  ];
  const file = join(sessions, `rollout-2026-12-14T00-00-00-${uuid(1)}.jsonl`);
  const same = turn(2).map((l) => ({ ...l, payload: { ...l.payload, ...(l.payload.message && { message: "Same time" }) } }));
  const start = lines({ type: "session_meta", payload: { cwd: "C:\\work\\app" } }, ...turn(1, 5e6), ...turn(2), ...same);
  writeFileSync(file, start);
  const id = async () => {
    const [c] = await conversations(new Set());
    const all = await replies(c);
    assert.equal(new Set(all.map((r) => r.id)).size, all.length);
    return { path: c.path, place: c.place, id: all.find((r) => r.prompt === "Question 2")?.id, count: all.length };
  };
  const short = await id();
  assert.ok(short.path && short.id);
  writeFileSync(file, start + lines(...turn(3, 4e6)));
  const long = await id();
  assert.equal(long.count, 3); // the first turn is no longer in what is read
  assert.deepEqual({ ...long, count: 0 }, { ...short, count: 0 });
});

test("a terminal conversation is listed behind many transcripts that belong to chats", async () => {
  const transcript = (entrypoint: string) =>
    lines(
      { type: "user", uuid: "u1", entrypoint, cwd: "C:\\work\\app", timestamp: "2026-12-14T00:00:00Z", message: { content: "Hello" } },
      { type: "assistant", entrypoint, message: { content: [{ type: "text", text: "Hi." }] } },
    );
  writeFileSync(join(projects, `${uuid(100)}.jsonl`), transcript("cli"));
  await new Promise((resolve) => setTimeout(resolve, 30));
  for (let n = 101; n < 131; n++) writeFileSync(join(projects, `${uuid(n)}.jsonl`), transcript("sdk-cli"));
  const listed = (await conversations(new Set())).filter((c) => c.kind === "claude");
  assert.deepEqual(listed.map((c) => c.id), [`claude:${uuid(100)}`]);
});

test("a transcript is opened again only after it was written", async () => {
  const file = join(projects, `${uuid(200)}.jsonl`);
  const write = (title: string, at: Date) => {
    writeFileSync(file, lines({ type: "ai-title", aiTitle: title }, { type: "assistant", entrypoint: "cli", message: { content: [{ type: "text", text: "Hi." }] } }));
    utimesSync(file, at, at);
  };
  const title = async () => (await conversations(new Set())).find((c) => c.file === file)?.title;
  const now = new Date();
  write("First", now);
  assert.equal(await title(), "First");
  write("Other", now); // the same time and size: nothing tells it apart, so the file was not opened
  assert.equal(await title(), "First");
  write("Longer", now); // a coarse clock can give a later write the same time
  assert.equal(await title(), "Longer");
  write("Second", new Date(now.getTime() + 1000));
  assert.equal(await title(), "Second");
});

test("a transcript that grew keeps what its earlier lines said", async () => {
  const file = join(projects, `${uuid(300)}.jsonl`);
  const at = "2026-12-14T00:00:01.000Z";
  writeFileSync(file, lines({ type: "user", cwd: "C:\\work\\app", timestamp: at, message: { content: "Go" } }));
  const listed = async () => (await conversations(new Set())).find((c) => c.file === file);
  assert.equal(await listed(), undefined);
  appendFileSync(file, lines({ type: "assistant", message: { content: [{ type: "text", text: "Hi." }] } }));
  assert.deepEqual([(await listed())?.title, (await listed())?.askedAt], ["Go", Date.parse(at)]);
  // Only what was added is read: an earlier line changed in place is not looked at again.
  writeFileSync(file, readFileSync(file, "utf8").replace('"Go"', '"No"') + lines({ type: "assistant", message: { content: [{ type: "text", text: "Done." }] } }));
  assert.equal((await listed())?.title, "Go");
});

test("a transcript whose last reply fell out of what is read is not listed", async () => {
  const file = join(projects, `${uuid(301)}.jsonl`);
  writeFileSync(file, lines({ type: "user", message: { content: "Go" } }, { type: "assistant", message: { content: [{ type: "text", text: "Hi." }] } }));
  const find = async () => (await conversations(new Set())).find((c) => c.file === file);
  const listed = async () => !!(await find());
  const c = await find();
  assert.ok(c);
  // Six megabytes of tool output with no reply in it: a reading of the file finds nothing to say any more.
  appendFileSync(file, lines({ type: "user", message: { content: [{ type: "tool_result", content: "x".repeat(7 * 1024 * 1024) }] } }, { type: "user", message: { content: "And now" } }));
  assert.equal((await replies(c)).length, 0);
  assert.equal(await listed(), false);
  // A line that only calls a tool is no reply.
  appendFileSync(file, lines({ type: "assistant", message: { content: [{ type: "tool_use", name: "x" }] } }));
  assert.equal(await listed(), false);
  appendFileSync(file, lines({ type: "assistant", message: { content: [{ type: "text", text: "Back." }] } }));
  assert.equal(await listed(), true);
});
