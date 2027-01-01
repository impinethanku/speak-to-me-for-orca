import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import type { Reply } from "../src/replies.ts";
import { conversationForSession, conversations, follow, latestReplies, remoteChats, remoteId, remoteParts, toReplies, type Exec, type Followed, type RemoteAgent, type RemoteConversation, type RemoteRead } from "../src/sources/remote.ts";

// The background reader keeps its settings in Orca's data folder; point it and the temp folder at an empty one before loading it.
process.env.TEMP = process.env.TMP = process.env.TMPDIR = process.env.ORCA_USER_DATA_PATH = mkdtempSync(join(tmpdir(), "speak-to-me-test-"));
const background = await import("../src/background.ts");

const agent: RemoteAgent = {
  orcaSessionId: "session-1",
  kind: "chat",
  agent: "codex",
  state: "done",
  title: "Remote bot",
  updatedAt: 1_700_000_000_000,
};

const chat = conversations("Orca-Server", [agent, { ...agent, orcaSessionId: "terminal-1", kind: "terminal" }])[0];
const read = (entries: RemoteRead["entries"], state = "done"): RemoteRead => ({ entries, state });

test("remote ids round-trip and keep the environment separate", () => {
  const id = remoteId("Orca-Server", "session-1");
  assert.equal(id, "remote:Orca-Server:session-1");
  assert.deepEqual(remoteParts(id), { environment: "Orca-Server", sessionId: "session-1" });
  assert.equal(remoteParts("chat:session-1"), undefined);
});

test("a focused remote chat is matched by its session id", () => {
  const listed = [{ id: "chat:local-1" }, { id: "remote:Orca-Server:remote-1" }];
  assert.equal(conversationForSession(listed, "local-1"), "chat:local-1");
  assert.equal(conversationForSession(listed, "remote-1"), "remote:Orca-Server:remote-1");
  assert.equal(conversationForSession(listed, "missing-1"), null);
});

test("only remote chats are listed, with the remote id and no local path", () => {
  const listed = conversations("Orca-Server", [agent, { ...agent, orcaSessionId: "terminal-1", kind: "terminal" }]);
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, "remote:Orca-Server:session-1");
  assert.equal(listed[0].source, "chat");
  assert.equal(listed[0].path, "");
  assert.equal(listed[0].sessionId, "session-1");
  assert.equal(listed[0].environment, "Orca-Server");
  assert.equal(listed[0].epoch, "remote");
});

test("entries newest first become replies, one per user message", () => {
  const replies = toReplies(chat, read([
    { kind: "message", role: "user", text: "First question?" },
    { kind: "message", role: "assistant", text: "First answer." },
    { kind: "tool", name: "shell", state: "completed" },
    { kind: "message", role: "user", text: "Second question?" },
    { kind: "message", role: "assistant", text: "Second answer." },
  ]));
  assert.equal(replies.length, 2);
  assert.equal(replies[0].prompt, "First question?");
  assert.equal(replies[0].answer, "First answer.");
  assert.equal(replies[1].prompt, "Second question?");
  assert.equal(replies[1].answer, "Second answer.");
  assert.equal(replies[1].conversationId, chat.id);
  assert.equal(replies[1].ready, true);
  assert.equal(replies[1].fromAgent, false);
});

test("a working turn is not ready, and only the newest turn is returned for auto-read", () => {
  const replies = toReplies(chat, read([
    { kind: "message", role: "user", text: "Old question?" },
    { kind: "message", role: "assistant", text: "Old answer." },
    { kind: "message", role: "user", text: "Latest question?" },
    { kind: "message", role: "assistant", text: "Still working." },
  ], "working"));
  assert.equal(replies.length, 2);
  assert.equal(replies[1].ready, false);
  assert.equal(replies[1].done, false);
  assert.equal(replies[0].ready, true);
  assert.deepEqual(latestReplies(chat, read([
    { kind: "message", role: "user", text: "Old question?" },
    { kind: "message", role: "assistant", text: "Old answer." },
    { kind: "message", role: "user", text: "Latest question?" },
    { kind: "message", role: "assistant", text: "Latest answer." },
  ])).map((r) => r.answer), ["Latest answer."]);
});

test("a finished turn that ends on a tool call is not ready", () => {
  const replies = toReplies(chat, read([
    { kind: "message", role: "user", text: "Question?" },
    { kind: "message", role: "assistant", text: "Running a command." },
    { kind: "tool", name: "shell", state: "completed" },
  ]));
  assert.equal(replies.length, 1);
  assert.equal(replies[0].ready, false);
});

test("a new question without an answer does not replay the previous answer", () => {
  const replies = latestReplies(chat, read([
    { kind: "message", role: "user", text: "Previous question?" },
    { kind: "message", role: "assistant", text: "Previous answer." },
    { kind: "message", role: "user", text: "New question?" },
  ]));
  assert.deepEqual(replies, []);
});

test("a reply id is stable for the same prompt and answer", () => {
  const entries: RemoteRead["entries"] = [
    { kind: "message", role: "user", text: "Question?" },
    { kind: "message", role: "assistant", text: "Answer." },
  ];
  assert.equal(toReplies(chat, read(entries))[0].id, toReplies(chat, read(entries))[0].id);
});

test("remote chats are capped at forty", () => {
  const agents = Array.from({ length: 50 }, (_, i) => ({ ...agent, orcaSessionId: `session-${i}` }));
  assert.equal(conversations("Orca-Server", agents).length, 40);
});

const ask = (text: string) => ({ kind: "message", role: "user", text });
const say = (text: string) => ({ kind: "message", role: "assistant", text });
const turn = (question: string, answer: string) => [ask(question), say(answer)];

const tool = (state = "completed", name = "Bash") => ({ kind: "tool", name, state });
/** Turns of other talk, two entries each. The CLI gives a hundred entries at most. */
const talk = (turns: number, from = 0) => Array.from({ length: turns }, (_, i) => turn(`Question ${from + i}?`, `Answer ${from + i}.`)).flat();

/**
 * One chat read again and again as it grows, each read holding only its newest hundred entries
 * and placed after the one before, as `remoteChats` does. Every finished reply has to keep the id
 * it was first given, and no two may share one.
 */
function growing(id: string) {
  const c = { ...chat, id: `remote:Orca-Server:${id}` };
  const ids = new Map<number, string>();
  let last: Followed | undefined;
  return (all: RemoteRead["entries"], state = "done") => {
    const now = read(all.slice(-100), state);
    const before = last?.told;
    last = follow(c, now, last);
    const replies = toReplies(c, now);
    // The replies are the last of the chat's turns in which the agent said something.
    const turns = all.filter((e, i) => e.role === "assistant" && !all.slice(all.findLastIndex((u, at) => at < i && u.role === "user") + 1, i).some((b) => b.role === "assistant")).length;
    replies.forEach((r, i) => {
      const n = turns - replies.length + i;
      // A reply still being written is named by what it says so far, and one whose question slid out, without the question.
      if (!r.ready || (i === 0 && now.entries[0]?.role !== "user")) return;
      assert.equal(r.id, ids.get(n) ?? r.id, `turn ${n} was renamed`);
      ids.set(n, r.id);
    });
    assert.equal(new Set(ids.values()).size, ids.size, "two turns share an id");
    return { replies, wrote: before !== undefined && last.told > before };
  };
}

test("a read nobody followed numbers the same question and answer by itself", () => {
  const twice = { ...chat, id: "remote:Orca-Server:twice" };
  const [first] = toReplies(twice, read(turn("Run the tests.", "All pass.")));
  const both = toReplies(twice, read([...turn("Run the tests.", "All pass."), ...turn("Run the tests.", "All pass.")]));
  assert.equal(both[0].id, first.id);
  assert.notEqual(both[1].id, first.id);
  assert.deepEqual(latestReplies(twice, read([...turn("Run the tests.", "All pass."), ...turn("Run the tests.", "All pass.")])).map((r) => r.id), [both[1].id]);
  assert.equal(first.id.split(":").length, 4);
});

test("the same question answered the same way again is another reply, also after the first slid out of the read", () => {
  const next = growing("slides");
  const tests = turn("run tests", "281 pass.");
  let all = [...tests];
  const [first] = next(all).replies;
  // A hundred entries of other talk, read as they come: the first turn slides out.
  for (let i = 0; i < 50; i++) next((all = [...all, ...talk(1, i)]));
  assert.ok(next(all).replies.every((r) => r.answer !== "281 pass."));
  const again = next((all = [...all, ...tests])).replies.at(-1)!;
  assert.equal(again.answer, "281 pass.");
  assert.notEqual(again.id, first.id);
  // The entries only slide, and the chat changes without a word: every reply keeps its id (checked in `growing`).
  next((all = [...all, ...turn("Something else?", "Yes.")]));
  next(all);
});

test("a third same answer that comes as the first slides out is not taken for the second", () => {
  const next = growing("third");
  const tests = turn("run tests", "281 pass.");
  // The hundred entries are full, with the same turn at both ends.
  let all = [...tests, ...talk(48), ...tests];
  const [first, second] = [next(all).replies.at(0)!, next(all).replies.at(-1)!];
  assert.notEqual(second.id, first.id);
  const third = next((all = [...all, ...tests])).replies;
  assert.equal(third.length, 50);
  assert.equal(third.at(-2)!.id, second.id);
  assert.notEqual(third.at(-1)!.id, second.id);
  assert.notEqual(third.at(-1)!.id, first.id);
  // And a fourth one, arriving more than a whole read later.
  const fourth = next((all = [...all, ...talk(100, 100), ...tests])).replies.at(-1)!;
  assert.equal(new Set([first.id, second.id, third.at(-1)!.id, fourth.id]).size, 4);
});

test("after the chat is cleared the same question and answer are new replies, each with an id not used before", () => {
  const next = growing("cleared");
  const tests = turn("run tests", "281 pass.");
  const cleared = { kind: "message", role: "system", text: "Context cleared" };
  const before = next([...tests, ...tests]).replies.map((r) => r.id);
  // The CLI's read starts at the divider: nothing of the old talk is in it. `growing` counts turns over all of it.
  const c = { ...chat, id: "remote:Orca-Server:cleared-2" };
  let last = follow(c, read([...tests, ...tests]));
  const ids = [...before.map((id) => id.replace("cleared", "cleared-2"))];
  for (const entries of [[cleared, ...tests], [cleared, ...tests, ...tests], [cleared, ...tests, ...tests, ...tests]]) {
    const now = read(entries);
    last = follow(c, now, last);
    const replies = toReplies(c, now);
    assert.deepEqual(replies.slice(0, -1).map((r) => r.id), ids.slice(2)); // the ones after the divider keep theirs
    assert.ok(!ids.includes(replies.at(-1)!.id), "an id was used again");
    ids.push(replies.at(-1)!.id);
  }
  assert.equal(new Set(ids).size, 5);
  // Words of the agent's with no question before them, the same before and after the divider.
  const greeting = { ...chat, id: "remote:Orca-Server:cleared-3" };
  const [hello, again] = [read([say("Hello.")]), read([cleared, say("Hello.")])];
  follow(greeting, again, follow(greeting, hello));
  assert.notEqual(toReplies(greeting, again)[0].id, toReplies(greeting, hello)[0].id);
});

test("two long turns that end in the same words, each longer than a read, are two replies", () => {
  const next = growing("long-turns");
  let all: RemoteRead["entries"] = [ask("Go."), ...Array.from({ length: 120 }, () => tool()), say("Done.")];
  const [one] = next(all).replies;
  // Nothing of the next read lines up with the last: the person's message in between slid out unseen.
  all = [...all, ask("Go."), ...Array.from({ length: 120 }, () => tool("completed", "Edit")), say("Done.")];
  const [two] = next(all).replies;
  assert.deepEqual([one.answer, two.answer], ["Done.", "Done."]);
  assert.notEqual(two.id, one.id);
  assert.equal(next(all).replies[0].id, two.id);
});

test("two long turns that end in the same words are two replies when every tool in them has one name and no text", () => {
  const next = growing("long-turns-alike");
  const long = [ask("Go."), ...Array.from({ length: 120 }, () => tool()), say("Done.")];
  const [one] = next(long).replies;
  // The chat is read again while the second turn runs, as it is whenever it changes: the question is seen once.
  assert.equal(next([...long, ask("Go."), ...Array.from({ length: 60 }, () => tool())], "working").wrote, true);
  const [two] = next([...long, ...long]).replies;
  assert.deepEqual([one.answer, two.answer], ["Done.", "Done."]);
  assert.notEqual(two.id, one.id);
});

test("after a rewind the answer the chat ends on again is taken for a new one", () => {
  // Orca's rewind takes the chat's last entries away. The read then lines up with nothing, and the
  // answer before them gets another id.
  const c = { ...chat, id: "remote:Orca-Server:rewind" };
  const one = read([...turn("a", "x"), ...turn("b", "y")]);
  const first = follow(c, one);
  const two = read(turn("a", "x"));
  const second = follow(c, two, first);
  assert.equal(toReplies(c, two)[0].id, `${toReplies(c, one)[0].id}:4`);
  assert.equal(second.told, first.told); // but the person is not said to have written
});

test("a read that lines up with nothing counts only the person's messages that are in it", () => {
  const c = { ...chat, id: "remote:Orca-Server:apart" };
  // One turn; between two reads more goes by than a read holds, and the person writes nothing.
  const first = follow(c, read([ask("go"), tool("completed", "Read"), tool("completed", "Grep")], "working"));
  const done = read([tool("completed", "Edit"), tool("completed", "Bash"), say("done")]);
  const second = follow(c, done, first);
  assert.equal(second.told, first.told);
  assert.deepEqual(toReplies(c, done).map((r) => [r.answer, r.ready]), [["done", true]]);
  // The same again, and this time a message of theirs is in the read.
  const third = follow(c, read([tool("completed", "Write"), ask("and now?"), tool("running", "Test")], "working"), second);
  assert.equal(third.told, second.told + 1);
  // Orca moves a message sent while the agent worked behind what the agent wrote meanwhile: it was counted already.
  const moved = { ...chat, id: "remote:Orca-Server:moved" };
  const sent = follow(moved, read([ask("b"), say("part"), tool(), ask("m"), tool(), say("y")], "working"));
  const answered = follow(moved, read([ask("b"), say("part"), tool(), tool(), say("y"), ask("m"), say("z")]), sent);
  assert.equal(answered.told, sent.told);
  // The same words once more than the last read had them are one message more.
  const more = follow(moved, read([ask("b"), tool(), ask("m"), say("z"), ask("m")], "working"), answered);
  assert.equal(more.told, answered.told + 1);
});

test("a read shorter or longer than the last one lines up with it", () => {
  const c = { ...chat, id: "remote:Orca-Server:sizes" };
  const ids = new Map<string, string>();
  let last: Followed | undefined;
  const next = (entries: RemoteRead["entries"]) => {
    const now = read(entries);
    const told = last?.told;
    last = follow(c, now, last);
    for (const r of toReplies(c, now)) {
      assert.equal(r.id, ids.get(r.answer) ?? r.id, `${r.answer} was renamed`);
      ids.set(r.answer, r.id);
    }
    assert.equal(new Set(ids.values()).size, ids.size);
    return told === undefined ? 0 : last.told - told;
  };
  let all = talk(60);
  next(all.slice(-100));
  // A hundred entries, then forty: the read is cut by bytes too. One new turn is in it.
  all = [...all, ...talk(1, 60)];
  assert.equal(next(all.slice(-40)), 1);
  assert.equal(next(all.slice(-40)), 0);
  // Then a hundred again, starting where the forty did: the thirty turns since are new.
  all = [...all, ...talk(30, 61)];
  assert.equal(next(all.slice(-100)), 30);
  assert.equal(ids.size, 81); // the fifty turns of the first read and the thirty-one since
});

test("what is remembered of a chat between reads holds none of its text", () => {
  const c = { ...chat, id: "remote:Orca-Server:no-text" };
  const words = "The quick brown fox jumps over the lazy dog. ".repeat(40);
  const one = read([ask(`Tell me: ${words}`), tool(), say(`Here: ${words}`), ask("And?"), say("Writing: The quick")], "working");
  const kept = follow(c, one);
  const all = JSON.stringify({ ...kept, turnOf: [...kept.turnOf] });
  assert.ok(!/quick|Tell|Here|And|Writing/.test(all), all);
  assert.ok(all.length < 800, String(all.length));
  // It still knows the message being written by its start, also when Orca shortens it to its start and "…".
  const two = read([...one.entries.slice(0, -1), { ...say(`Writing: ${words.slice(0, 900)}…`), shortened: true }], "working");
  const then = follow(c, two, kept);
  assert.deepEqual([then.before, then.told], [kept.before, kept.told]);
  assert.equal(toReplies(c, two)[0].id, toReplies(c, one)[0].id);
});

test("a message being written is the same message when Orca shortens it to a start shorter than it showed", () => {
  const cut = (text: string) => ({ ...say(`${text}…`), shortened: true });
  const cleared = { kind: "message", role: "system", text: "Context cleared" };
  // In the chat's first turn, and in a read that starts at the divider of a cleared chat.
  for (const [name, head] of [["cut-first", []], ["cut-cleared", [cleared, ...turn("a", "x")]]] as const) {
    const c = { ...chat, id: `remote:Orca-Server:${name}` };
    const one = read([...head, ask("Hi"), say("Y".repeat(40))], "working");
    const first = follow(c, one);
    const two = read([...head, ask("Hi"), cut("Y".repeat(38))], "working");
    const second = follow(c, two, first);
    assert.deepEqual([second.before, second.told], [first.before, first.told], name);
    assert.deepEqual(toReplies(c, two).slice(0, -1).map((r) => r.id), toReplies(c, one).slice(0, -1).map((r) => r.id), name);
  }
  // Orca cuts at a whole character and makes room for "…" and its mark: up to 23 bytes, and no more.
  for (const [name, whole, start, same] of [
    ["cut-korean", "가".repeat(40), "가".repeat(33), true],
    ["cut-emoji", `${"b".repeat(10)}😀${"a".repeat(19)}`, "b".repeat(10), true],
    ["cut-far", "Y".repeat(40), "Y".repeat(16), false],
    ["cut-other", "Y".repeat(40), `${"Y".repeat(37)}Z`, false],
    // The start ends in a character JSON writes with more bytes than the text has: the text's own bytes count.
    ["cut-newline", `${"Y".repeat(20)}\n${"Y".repeat(23)}`, `${"Y".repeat(20)}\n`, true],
    ["cut-newline-far", `${"Y".repeat(20)}\n${"Y".repeat(24)}`, `${"Y".repeat(20)}\n`, false],
    ["cut-quote", `${"Y".repeat(30)}"${"Y".repeat(9)}`, `${"Y".repeat(30)}"`, true],
    ["cut-control", `${"Y".repeat(30)}\u0001\t${"Y".repeat(8)}`, `${"Y".repeat(30)}\u0001`, true],
    ["cut-control-other", `${"Y".repeat(30)}\u0001${"Y".repeat(9)}`, `${"Y".repeat(30)}\u0002`, false],
  ] as const) {
    const c = { ...chat, id: `remote:Orca-Server:${name}` };
    const first = follow(c, read([ask("Hi"), say(whole)], "working"));
    assert.equal(follow(c, read([ask("Hi"), cut(start)], "working"), first).before === first.before, same, name);
  }
  // A whole message is never shorter than it was, and "…" at its end is its own.
  const c = { ...chat, id: "remote:Orca-Server:cut-not" };
  const first = follow(c, read([ask("Hi"), say("Y".repeat(40))], "working"));
  assert.notEqual(follow(c, read([ask("Hi"), say("Y".repeat(38))], "working"), first).before, first.before);
  assert.notEqual(follow(c, read([ask("Hi"), say(`${"Y".repeat(38)}…`)], "working"), first).before, first.before);
});

test("a read that ends on a message of the agent's with nothing in it yet lines up when the words come", () => {
  const c = { ...chat, id: "remote:Orca-Server:empty-last" };
  const first = follow(c, read([ask("go"), say("")], "working"));
  assert.deepEqual([first.size, first.starts.length], [0, 1]);
  const same = follow(c, read([ask("go"), say("Hello.")], "working"), first);
  assert.deepEqual([same.before, same.told], [first.before, first.told]);
  // Also when its question has left the read and the person has written after it.
  const on = read([say("other"), ask("next"), say("ok")]);
  const then = follow(c, on, first);
  assert.deepEqual([then.before, then.told], [1, first.told + 1]);
  assert.deepEqual(toReplies(c, on).map((r) => r.answer), ["other", "ok"]);
  // What is in its place has to be a message of the agent's.
  assert.notEqual(follow(c, read([ask("go"), tool()], "working"), first).before, first.before);
});

test("a read whose last message Orca had already shortened lines up with the next", () => {
  const c = { ...chat, id: "remote:Orca-Server:cut-last" };
  const cut = { ...say(`${"Y".repeat(40)}…`), shortened: true };
  const one = read([ask("Hi"), cut], "working");
  const first = follow(c, one);
  assert.equal(first.size, 43); // "…" is counted with it
  // The same again when the turn is over, and then with more after it.
  const two = read([ask("Hi"), cut]);
  const second = follow(c, two, first);
  assert.deepEqual([second.before, second.told], [first.before, first.told]);
  const three = read([ask("Hi"), cut, ...turn("And?", "Yes.")]);
  const third = follow(c, three, second);
  assert.deepEqual([third.before, third.told], [second.before, second.told + 1]);
  assert.equal(toReplies(c, three)[0].id, toReplies(c, two)[0].id);
  // Another start in its place is another message.
  assert.notEqual(follow(c, read([ask("Hi"), { ...say(`${"Y".repeat(39)}Z…`), shortened: true }], "working"), first).before, first.before);
});

test("a message being written lines up where it stood, not with an earlier answer that starts like it", () => {
  const c = { ...chat, id: "remote:Orca-Server:cut-twice" };
  // The same long answer twice. The first is shortened; the second is still being written and starts like it.
  const long = { ...say(`${"X".repeat(50)}…`), shortened: true };
  const one = read([ask("run"), long, ask("run"), say("X".repeat(40))], "working");
  const first = follow(c, one);
  const [known] = toReplies(c, one);
  const two = read([ask("run"), long, ask("run"), { ...say(`${"X".repeat(39)}…`), shortened: true }], "working");
  const second = follow(c, two, first);
  // Not lined up two entries on, where the first answer stands and starts like the second did.
  assert.deepEqual([second.before, second.told], [0, 2]);
  assert.equal(toReplies(c, two)[0].id, known.id);
  const three = read([ask("run"), long, ask("run"), long]);
  const third = follow(c, three, second);
  assert.equal(third.told, 2);
  // The second answer never gets an id the first one had.
  const ids = toReplies(c, three).map((r) => r.id);
  assert.ok(![known.id, ids[0]].includes(ids[1]), ids.join(" "));
});

test("a message that was being written lines up when it is finished and the person has written after it", () => {
  const next = growing("written-then-asked");
  let all = [...turn("a", "x"), ask("q"), say("It is")];
  next(all, "working");
  // The agent finished and the person wrote again before the next read: the earlier reply keeps its id (`growing` checks).
  all = [...all.slice(0, -1), say("It is fine."), ask("Thanks, next."), say("On it")];
  assert.equal(next(all, "working").wrote, true);
  // A tool is not a message being written: an answer in its place is another turn.
  const c = { ...chat, id: "remote:Orca-Server:tool-last" };
  const first = follow(c, read([ask("go"), tool()], "working"));
  assert.notEqual(follow(c, read([ask("go"), say("Done.")]), first).before, first.before);
});

test("a message still being written and a tool still running do not make a new turn of it", () => {
  const next = growing("writing");
  let all = [...turn("Old?", "Old."), ask("Look at it."), say("Let me"), tool("running")];
  next(all, "working");
  all = [...all.slice(0, -1), tool("completed"), say("It is")];
  assert.equal(next(all, "working").wrote, false);
  all = [...all.slice(0, -1), say("It is fine.")];
  const done = next(all);
  assert.equal(done.wrote, false);
  assert.equal(done.replies.at(-1)!.answer, "It is fine.");
  assert.equal(done.replies.at(-1)!.id.split(":").length, 4); // the first with these words: no number
  // The chat's first turn, with no finished one before it to go by.
  const first = growing("writing-first");
  first([ask("Hi."), say("Let")], "working");
  assert.equal(first([ask("Hi."), say("Let me look.")], "working").wrote, false);
  assert.equal(first([ask("Hi."), say("Let me look."), tool("running")], "working").wrote, false);
});

test("the person writing again is noticed in the same words too, also while their earlier message slides out", () => {
  // A turn of ninety-nine tool calls fills the read; then the agent answers and the person writes the same again.
  const long = growing("continue-long");
  let all: RemoteRead["entries"] = [ask("continue"), ...Array.from({ length: 99 }, () => tool())];
  assert.equal(long(all, "working").wrote, false); // the first read: written before anyone listened
  assert.equal(long((all = [...all, say("Done.")])).wrote, false); // the agent wrote, not the person
  assert.equal(long((all = [...all, ask("continue")]), "working").wrote, true);
  assert.equal(long(all, "working").wrote, false);
  assert.equal(long((all = [...all, tool(), tool()]), "working").wrote, false); // it only slides

  // Two "continue" in the read; the third is written as the first slides out.
  const three = growing("continue-three");
  all = [...turn("continue", "One."), ...talk(48), ...turn("continue", "Two.")];
  three(all);
  assert.equal(three((all = [...all, ask("continue")]), "working").wrote, true);
  assert.equal(three((all = [...all, say("Three.")])).wrote, false);
  assert.equal(three((all = [...all, ask("Something else.")]), "working").wrote, true);
});

/** A stand-in for the Orca CLI and the servers behind it: no CLI runs and no server is asked. */
function servers(listed: Record<string, RemoteAgent[] | Error>) {
  const reads: Record<string, RemoteRead | Error> = {};
  const calls: string[] = [];
  /** Listings and reads asked for while `hold` is set wait until `release` is called. */
  const held: (() => void)[] = [];
  const state = { listed, reads, calls, hold: "" as "" | "list" | "read", release: () => held.splice(0).forEach((go) => go()) };
  const exec: Exec = async (args) => {
    const [, what] = args;
    const environment = args[args.indexOf("--environment") + 1];
    calls.push(what === "list" ? `list ${environment}` : `read ${args[2]}`);
    const answer = what === "list" ? listed[environment] : reads[args[2]];
    if (state.hold === what) await new Promise<void>((resolve) => held.push(resolve));
    if (!answer || answer instanceof Error) throw answer ?? new Error("unknown");
    return JSON.stringify({ ok: true, result: what === "list" ? { agents: answer } : answer });
  };
  return { ...state, exec, set hold(value: "" | "list" | "read") { state.hold = value; }, state };
}
const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
};
const clock = (now: number) => mock.timers.enable({ apis: ["Date"], now });
const remoteAgent = (id: string, updatedAt = 1) => ({ ...agent, orcaSessionId: id, updatedAt });

test("the chat in use on a paired server with more than forty is read wherever it is listed", () => {
  const rest = Array.from({ length: 44 }, (_, i) => remoteAgent(`rest-${i}`, i + 1));
  const server = servers({ A: [...rest, remoteAgent("used", 100)] });
  for (const { orcaSessionId } of [...rest, remoteAgent("used")]) server.reads[orcaSessionId] = read(turn("Hi", "Old."));
  return reader(server, 440_000_000, async ({ run, spoken }) => {
    await run(40);
    server.reads.used = read([...turn("Hi", "Old."), ...turn("How many?", "Three are left.")]);
    server.listed.A = [...rest, remoteAgent("used", 101)];
    await run(25);
    assert.deepEqual(spoken, ["From Remote bot. Three are left."]);
  });
});

test("a remote chat is read beside the caller, and only as read at the revision it is listed with", async () => {
  clock(5_000_000);
  try {
    const server = servers({ A: [remoteAgent("s1", 1)] });
    server.reads.s1 = read(turn("Q1?", "A1."));
    const remotes = remoteChats(() => ["A"], server.exec);
    assert.deepEqual(remotes.list().conversations, []); // nothing waits for the listing
    await settle();
    const [c1] = remotes.list().conversations;
    server.state.hold = "read";
    assert.equal(remotes.latest(c1), undefined); // nor for the read: it is on its way
    assert.equal(remotes.asked(c1), undefined);
    assert.equal(remotes.latest(c1), undefined);
    assert.deepEqual(server.calls, ["list A", "read s1"]); // one read, however often it is asked for
    server.state.hold = "";
    server.release();
    await settle();
    assert.equal(latestReplies(c1, remotes.latest(c1)!)[0].answer, "A1.");
    assert.equal(remotes.asked(c1), 0);
    // The listing moves on within the three seconds a read is reused: the old read is not given for the new revision.
    server.listed.A = [remoteAgent("s1", 2)];
    server.reads.s1 = read([...turn("Q1?", "A1."), ...turn("Q2?", "A2.")]);
    mock.timers.tick(10_001);
    remotes.list();
    await settle();
    const [c2] = remotes.list().conversations;
    assert.equal(c2.updatedAt, 2);
    assert.equal(remotes.latest(c2), undefined);
    assert.equal(remotes.asked(c2), undefined);
    await settle();
    assert.equal(latestReplies(c2, remotes.latest(c2)!)[0].answer, "A2.");
    // The person wrote Q2 after the first read: that is when they were last seen to write.
    assert.equal(remotes.asked(c2), Date.now());
    // A read that fails is told to the caller, and tried again later, not at once.
    server.listed.A = [remoteAgent("s1", 3)];
    server.reads.s1 = new Error("the server went away");
    mock.timers.tick(10_001);
    remotes.list();
    await settle();
    const [c3] = remotes.list().conversations;
    assert.equal(remotes.latest(c3), undefined);
    await settle();
    const tried = server.calls.length;
    assert.throws(() => remotes.latest(c3), /went away/);
    assert.equal(server.calls.length, tried);
    await assert.rejects(remotes.read(c3), /went away/);
    server.reads.s1 = read(turn("Q3?", "A3."));
    mock.timers.tick(10_001);
    assert.equal(remotes.latest(c3), undefined);
    await settle();
    assert.equal(latestReplies(c3, remotes.latest(c3)!)[0].answer, "A3.");
  } finally {
    mock.timers.reset();
  }
});

test("a chat that appears after its server was first listed is new; the ones listed first are not", async () => {
  clock(6_000_000);
  try {
    const server = servers({ A: new Error("offline") });
    const remotes = remoteChats(() => ["A"], server.exec);
    const listing = async () => {
      mock.timers.tick(10_001);
      remotes.list();
      await settle();
      return remotes.list().conversations.map((c) => `${c.sessionId}${c.fresh ? " new" : ""}`);
    };
    assert.deepEqual(await listing(), []);
    // The first listing that works is what was there before, however late it comes.
    server.listed.A = [remoteAgent("old-1"), remoteAgent("old-2"), { ...remoteAgent("old-terminal"), kind: "terminal" }];
    assert.deepEqual(await listing(), ["old-1", "old-2"]);
    server.listed.A = [remoteAgent("made-later", 2), remoteAgent("old-1"), remoteAgent("old-2")];
    assert.deepEqual(await listing(), ["made-later new", "old-1", "old-2"]);
    assert.deepEqual(await listing(), ["made-later new", "old-1", "old-2"]);
    // A session the first listing left out shows up later with nothing changed since: it is not new, nor when it is listed again.
    server.listed.A = [remoteAgent("made-later", 2), remoteAgent("old-1"), remoteAgent("old-2"), remoteAgent("old-0", 0), remoteAgent("old-same", 1)];
    assert.deepEqual(await listing(), ["made-later new", "old-1", "old-2", "old-same", "old-0"]);
    assert.deepEqual(await listing(), ["made-later new", "old-1", "old-2", "old-same", "old-0"]);
  } finally {
    mock.timers.reset();
  }
});

test("a server that cannot be listed once keeps its chats, and a removed server does not come back", async () => {
  clock(7_000_000);
  try {
    let wanted = ["A", "B"];
    const server = servers({ A: [remoteAgent("a1")], B: [remoteAgent("b1")] });
    const remotes = remoteChats(() => wanted, server.exec);
    const ids = () => remotes.list().conversations.map((c) => c.sessionId);
    remotes.list();
    await settle();
    assert.deepEqual(ids(), ["a1", "b1"]);
    // B cannot be listed: its chats stay, and the panel is told.
    server.listed.B = new Error("timed out");
    mock.timers.tick(10_001);
    remotes.list();
    await settle();
    assert.deepEqual(ids(), ["a1", "b1"]);
    assert.deepEqual(remotes.list().problems, [{ environment: "B", message: "timed out" }]);
    // Still not after five minutes: then they go.
    mock.timers.tick(5 * 60_000);
    remotes.list();
    await settle();
    assert.deepEqual(ids(), ["a1"]);
    server.listed.B = [remoteAgent("b1")];
    mock.timers.tick(10_001);
    remotes.list();
    await settle();
    assert.deepEqual(ids(), ["a1", "b1"]);

    // A refresh for [A, B] is still running when B is taken out of the settings.
    mock.timers.tick(10_001);
    server.state.hold = "list";
    remotes.list();
    await settle();
    wanted = ["A"];
    server.state.hold = "";
    assert.deepEqual(ids(), ["a1"]); // gone at once
    await settle();
    assert.deepEqual(ids(), ["a1"]);
    assert.deepEqual(server.calls.slice(-3), ["list A", "list B", "list A"]); // the new refresh has ended, the older one has not
    // The older refresh ends last and must not bring B back.
    server.release();
    await settle();
    assert.deepEqual(ids(), ["a1"]);
    assert.deepEqual(remotes.list().problems, []);
    // Another setting changing asks no server again.
    const asked = server.calls.length;
    wanted = ["A"];
    remotes.list();
    await settle();
    assert.equal(server.calls.length, asked);
  } finally {
    mock.timers.reset();
  }
});

test("with more busy chats than reads at once, the chats that waited are read before the first ones are read again", async () => {
  clock(8_000_000);
  try {
    const names = ["s1", "s2", "s3", "s4", "s5", "s6"];
    const server = servers({ A: names.map((name) => remoteAgent(name, 1)) });
    for (const name of names) server.reads[name] = read(turn("Q?", `${name} says so.`));
    const remotes = remoteChats(() => ["A"], server.exec);
    remotes.list();
    await settle();
    /** What the reader does every tick: it asks for every chat that changed, in the order they are listed. */
    const askAll = () => remotes.list().conversations.map((c) => remotes.latest(c));
    const reads = () => server.calls.filter((call) => call.startsWith("read ")).map((call) => call.slice(5));
    server.state.hold = "read"; // the server is slow: every read hangs until it is released
    askAll();
    askAll();
    assert.deepEqual(reads(), ["s1", "s2", "s3", "s4"]);
    // Every chat changes again while its read is on its way.
    server.listed.A = names.map((name) => remoteAgent(name, 2));
    mock.timers.tick(10_001);
    remotes.list();
    await settle();
    askAll();
    assert.deepEqual(reads(), ["s1", "s2", "s3", "s4"]);
    // The four end: the two that waited go first, then the first ones again, and the rest wait in turn.
    server.release();
    await settle();
    askAll();
    assert.deepEqual(reads(), ["s1", "s2", "s3", "s4", "s5", "s6", "s1", "s2"]);
    server.release();
    await settle();
    assert.deepEqual(reads().slice(8), ["s3", "s4"]);
    const [, , , , c5, c6] = remotes.list().conversations;
    // They were read as they are listed now, not as they were when they began to wait.
    assert.deepEqual([c5, c6].map((c) => latestReplies(c, remotes.latest(c)!)[0].answer), ["s5 says so.", "s6 says so."]);
    server.state.hold = "";
    server.release();
    await settle();
    assert.equal(reads().length, 10);
  } finally {
    mock.timers.reset();
  }
});

test("what is kept of a chat's read goes when the chat is no longer listed; its replies keep their ids", async () => {
  clock(9_000_000);
  try {
    const tests = turn("Run the tests.", "All pass.");
    const server = servers({ A: [remoteAgent("stays"), remoteAgent("leaves")] });
    server.reads.stays = read(turn("Q?", "A."));
    server.reads.leaves = read([...tests, ...tests]);
    const remotes = remoteChats(() => ["A"], server.exec);
    const listing = async (...sessions: string[]) => {
      server.listed.A = sessions.map((session) => remoteAgent(session));
      mock.timers.tick(10_001);
      remotes.list();
      await settle();
      return remotes.list().conversations.find((c) => c.sessionId === "leaves");
    };
    const count = () => server.calls.filter((call) => call === "read leaves").length;
    const chat = (await listing("stays", "leaves"))!;
    assert.equal(remotes.latest(chat), undefined);
    await settle();
    const before = toReplies(chat, remotes.latest(chat)!).map((r) => r.id);
    assert.equal(remotes.asked(chat), 0);
    assert.equal(count(), 1);
    // Still listed: the read is kept, and asking about it reads nothing again.
    await listing("stays", "leaves");
    assert.equal(remotes.asked(chat), 0);
    assert.equal(count(), 1);
    // Gone from the listing and back, nothing changed: what was kept is gone, so it is read again.
    assert.equal(await listing("stays"), undefined);
    const back = (await listing("stays", "leaves"))!;
    server.reads.leaves = read(tests); // meanwhile the first of the two slid out of the read
    assert.equal(remotes.asked(back), undefined);
    assert.equal(count(), 2);
    await settle();
    assert.equal(remotes.asked(back), 0);
    // The second of the two is still the second: under another id it would be read out again.
    assert.deepEqual(toReplies(back, remotes.latest(back)!).map((r) => r.id), [before[1]]);

    // A read still running when its chat leaves the listing is left to end, and is not started twice.
    mock.timers.tick(3_001);
    server.state.hold = "read";
    assert.equal(remotes.latest(back), undefined);
    assert.equal(count(), 3);
    await listing("stays");
    const again = (await listing("stays", "leaves"))!;
    assert.equal(remotes.latest(again), undefined);
    assert.equal(count(), 3);
    server.state.hold = "";
    server.release();
    await settle();
    assert.equal(remotes.asked(again), 0);
    // Ended and no longer listed: now it goes too.
    await listing("stays");
    assert.equal(remotes.asked((await listing("stays", "leaves"))!), undefined);
    assert.equal(count(), 4);
  } finally {
    mock.timers.reset();
  }
});

test("the panel's read, made at once when no place is free, names the replies as the reader does", async () => {
  clock(9_300_000);
  try {
    const tests = turn("Run the tests.", "All pass.");
    const busy = ["b1", "b2", "b3", "b4"];
    const server = servers({ A: [remoteAgent("panel"), ...busy.map((name) => remoteAgent(name))] });
    server.reads.panel = read([...tests, ...tests]);
    for (const name of busy) server.reads[name] = read(turn("Q?", "A."));
    const remotes = remoteChats(() => ["A"], server.exec);
    remotes.list();
    await settle();
    const [shown] = remotes.list().conversations;
    const before = toReplies(shown, await remotes.read(shown)).map((r) => r.id);
    // The chat goes on, the first of the two slides out of the read, and four other chats take every place.
    server.listed.A = [remoteAgent("panel", 2), ...busy.map((name) => remoteAgent(name))];
    server.reads.panel = read(tests);
    mock.timers.tick(10_001);
    remotes.list();
    await settle();
    const [now, ...others] = remotes.list().conversations;
    server.state.hold = "read";
    for (const c of others) remotes.latest(c);
    const direct = remotes.read(now);
    await settle();
    assert.deepEqual(server.calls.slice(-5), ["read b1", "read b2", "read b3", "read b4", "read panel"]);
    server.state.hold = "";
    server.release();
    assert.deepEqual(toReplies(now, await direct).map((r) => r.id), [before[1]]);
  } finally {
    mock.timers.reset();
  }
});

test("a read that lines up with nothing does not say the person wrote", async () => {
  clock(9_400_000);
  try {
    const server = servers({ A: [remoteAgent("gap", 1)] });
    server.reads.gap = read([ask("go"), tool("completed", "Read"), tool("completed", "Grep")], "working");
    const remotes = remoteChats(() => ["A"], server.exec);
    const reread = async (rev: number) => {
      server.listed.A = [remoteAgent("gap", rev)];
      mock.timers.tick(10_001);
      remotes.list();
      await settle();
      const [c] = remotes.list().conversations;
      remotes.latest(c);
      await settle();
      return c;
    };
    assert.equal(remotes.asked(await reread(1)), 0);
    server.reads.gap = read([tool("completed", "Edit"), tool("completed", "Bash"), say("done")]);
    const c = await reread(2);
    assert.equal(latestReplies(c, remotes.latest(c)!)[0].answer, "done");
    assert.equal(remotes.asked(c), 0);
    server.reads.gap = read([tool("completed", "Write"), ask("and now?"), tool("running", "Test")], "working");
    assert.equal(remotes.asked(await reread(3)), Date.now());
  } finally {
    mock.timers.reset();
  }
});

test("a server taken out of the settings and added again starts over, with another epoch", async () => {
  clock(9_500_000);
  try {
    let wanted = ["A"];
    const tests = turn("Run the tests.", "All pass.");
    const server = servers({ A: [remoteAgent("a1")] });
    server.reads.a1 = read([...tests, ...tests]);
    const remotes = remoteChats(() => wanted, server.exec);
    const listing = async () => {
      mock.timers.tick(10_001);
      remotes.list();
      await settle();
      return remotes.list().conversations;
    };
    const [one] = await listing();
    assert.deepEqual((await listing()).map((c) => c.epoch), [one.epoch]); // the same while the server stays
    wanted = [];
    assert.deepEqual(await listing(), []);
    wanted = ["A"];
    // A chat made while the server was out is not new either: this listing is the server's first again.
    server.listed.A = [remoteAgent("made-meanwhile", 5), remoteAgent("a1")];
    const [made, two] = await listing();
    assert.notEqual(two.epoch, one.epoch);
    assert.equal(two.id, one.id);
    // Its replies are counted anew, so their ids say which adding of the server they are from:
    // the reader still knows the ids it read before, and none may come back.
    const idsOf = async (c: RemoteConversation) => toReplies(c, await remotes.read(c)).map((r) => r.id);
    const [before, after] = [await idsOf(one), await idsOf(two)];
    assert.equal(new Set([...before, ...after]).size, 4);
    assert.deepEqual([made.fresh, two.fresh], [undefined, undefined]);
    assert.deepEqual((await listing()).map((c) => c.epoch), [two.epoch, two.epoch]);
  } finally {
    mock.timers.reset();
  }
});

/** The background reader over remote chats, wired as the worker wires it, with one local chat beside them. */
async function reader(server: ReturnType<typeof servers>, now: number, during: (io: { run: (seconds: number) => Promise<void>; spoken: string[]; local: { replies: Reply[]; rev: string }; logs: string[] }) => Promise<void>, wanted = () => ["A"]) {
  mock.timers.enable({ apis: ["setInterval", "Date"], now });
  const run = async (seconds: number) => {
    for (let i = 0; i < seconds; i++) {
      mock.timers.tick(1_000);
      for (let k = 0; k < 50; k++) await new Promise((resolve) => setImmediate(resolve));
    }
  };
  const remotes = remoteChats(wanted, server.exec);
  const find = (id: string) => remotes.list().conversations.find((c) => c.id === id);
  const local = { replies: [] as Reply[], rev: "1" };
  const spoken: string[] = [];
  const logs: string[] = [];
  background.start({
    chats: async () => [{ id: "chat:local", epoch: "e", title: "Local" }, ...remotes.list().conversations],
    revisions: async () => new Map([["local", local.rev], ...remotes.list().conversations.map((c) => [c.id, String(c.updatedAt)] as [string, string])]),
    chatReplies: async (id) => {
      if (!id.startsWith("remote:")) return local.replies;
      const c = find(id);
      const got = c && remotes.latest(c);
      return c ? got && latestReplies(c, got) : [];
    },
    lastAsked: async (id) => {
      const c = find(id);
      return id.startsWith("remote:") && c ? remotes.asked(c) : 0;
    },
    pulse: async () => ({ conversationId: null, fingerprint: "" }),
    replies: async () => [],
    speak: () => new Promise(() => {}),
    synth: (text) => (spoken.push(text), new Promise(() => {})),
    log: (line) => logs.push(line),
  });
  background.panelPulse(false, { autoRead: true, wanted: "current", include: "answer", notes: true, rules: {}, voice: "en-US-AvaNeural", rate: "+0%", pitch: "+0Hz", volume: "+0%" } as never);
  try {
    await background.setMuted(false);
    await during({ run, spoken, local, logs });
  } finally {
    background.stop();
    mock.timers.reset();
  }
}
const localReply = (id: string, answer: string, at: number): Reply => ({ id: `chat:local:${id}`, conversationId: "chat:local", at, prompt: "Hi", fromAgent: false, answer, full: answer, done: true, idle: true, ready: true });

test("a server that does not answer holds up neither local replies nor the reading", () => {
  const server = servers({ A: [remoteAgent("slow-1"), remoteAgent("slow-2")] });
  server.reads["slow-1"] = read(turn("Q?", "Old remote answer."));
  server.reads["slow-2"] = read(turn("Q?", "Other old remote answer."));
  return reader(server, 50_000_000, async ({ run, spoken, local }) => {
    server.state.hold = "read"; // every read of a remote chat hangs
    await run(12);
    assert.ok(server.calls.includes("read slow-1") && server.calls.includes("read slow-2"));
    local.replies = [localReply("1", "The local answer.", Date.now())];
    local.rev = "2";
    await run(5);
    assert.deepEqual(spoken, ["From Local. The local answer."]);
    assert.equal(background.readingNow(), true);
  });
});

test("replies a remote chat had when its server was first listed are not read; a chat made later has its first reply read", () => {
  const server = servers({ A: [remoteAgent("before")] });
  server.reads.before = read(turn("Q?", "Said before the plugin started."));
  return reader(server, 60_000_000, async ({ run, spoken }) => {
    await run(15);
    assert.deepEqual(spoken, []);
    // A chat made on the server now, already answered when it is first listed.
    server.listed.A = [{ ...remoteAgent("made-now", 2), title: "New chat" }, remoteAgent("before")];
    server.reads["made-now"] = read(turn("Version?", "It is version two."));
    await run(20);
    assert.deepEqual(spoken, ["From New chat. It is version two."]);
    background.stopReading();
    // The old chat is read from its next answer on.
    server.listed.A = [{ ...remoteAgent("made-now", 2), title: "New chat" }, remoteAgent("before", 3)];
    server.reads.before = read([...turn("Q?", "Said before the plugin started."), ...turn("And now?", "Said just now.")]);
    await run(20);
    assert.deepEqual(spoken.slice(1), ["From Remote bot. Said just now."]);
  });
});

test("the same answer to the same question is read the second time too, and neither is read twice", () => {
  const server = servers({ A: [remoteAgent("same")] });
  server.reads.same = read(turn("Old?", "Old."));
  return reader(server, 70_000_000, async ({ run, spoken }) => {
    await run(15);
    for (const [rev, entries] of [[2, [...turn("Old?", "Old."), ...turn("Run the tests.", "All pass.")]], [3, [...turn("Old?", "Old."), ...turn("Run the tests.", "All pass."), ...turn("Run the tests.", "All pass.")]]] as const) {
      server.listed.A = [remoteAgent("same", rev)];
      server.reads.same = read([...entries]);
      await run(20);
      background.stopReading();
    }
    assert.deepEqual(spoken, ["From Remote bot. All pass.", "From Remote bot. All pass."]);
    // The chat changes again without a new answer, and its older entries slide out of the read: nothing is read again.
    server.listed.A = [remoteAgent("same", 4)];
    server.reads.same = read(turn("Run the tests.", "All pass."));
    await run(20);
    assert.equal(spoken.length, 2);
  });
});

test("a reply waiting to be read survives one listing that fails", () => {
  const server = servers({ A: [remoteAgent("wait")], });
  server.reads.wait = read(turn("Old?", "Old."));
  return reader(server, 80_000_000, async ({ run, spoken, local }) => {
    await run(15);
    // A long local reply is being read while the remote one finishes and waits its turn.
    local.replies = [localReply("2", "The local answer.", Date.now())];
    local.rev = "2";
    await run(5);
    assert.equal(spoken.length, 1);
    server.listed.A = [remoteAgent("wait", 2)];
    server.reads.wait = read([...turn("Old?", "Old."), ...turn("New?", "The remote answer.")]);
    await run(15);
    // The server cannot be listed for a while, then comes back.
    server.listed.A = new Error("timed out");
    await run(25);
    assert.equal(spoken.length, 1);
    background.stopReading();
    await run(8);
    assert.deepEqual(spoken.slice(1), ["From Remote bot. The remote answer."]);
  });
});

test("writing again in a remote chat stops its reply being read", () => {
  const server = servers({ A: [remoteAgent("talk")] });
  server.reads.talk = read(turn("Old?", "Old."));
  return reader(server, 90_000_000, async ({ run, spoken, logs }) => {
    await run(15);
    server.listed.A = [remoteAgent("talk", 2)];
    server.reads.talk = read([...turn("Old?", "Old."), ...turn("New?", "A long remote answer.")]);
    await run(20);
    assert.deepEqual(spoken, ["From Remote bot. A long remote answer."]);
    assert.equal(background.readingNow(), true);
    // The chat changes, but nobody wrote: the reading goes on.
    server.listed.A = [remoteAgent("talk", 3)];
    await run(15);
    assert.equal(background.readingNow(), true);
    // The person writes there again.
    server.listed.A = [remoteAgent("talk", 4)];
    server.reads.talk = read([...turn("Old?", "Old."), ...turn("New?", "A long remote answer."), ask("Stop, something else.")]);
    await run(15);
    assert.equal(background.readingNow(), false);
    assert.ok(logs.includes("Speak to Me: stopped, the person replied"));
  });
});

test("a third same answer that comes as the first slides out of the read is read out, once", () => {
  const server = servers({ A: [remoteAgent("slide")] });
  const tests = turn("run tests", "281 pass.");
  // The read is full, a hundred entries, with the same turn at both ends.
  let all = [...tests, ...talk(48), ...tests];
  const tell = (rev: number) => {
    server.listed.A = [remoteAgent("slide", rev)];
    server.reads.slide = read(all.slice(-100));
  };
  tell(1);
  return reader(server, 100_000_000, async ({ run, spoken }) => {
    await run(15);
    assert.deepEqual(spoken, []);
    all = [...all, ...tests];
    tell(2);
    await run(20);
    assert.deepEqual(spoken, ["From Remote bot. 281 pass."]);
    background.stopReading();
    // The chat changes without a word, then other talk slides everything along: nothing is read again.
    tell(3);
    await run(15);
    all = [...all, ...talk(1, 100)];
    tell(4);
    await run(20);
    background.stopReading();
    assert.deepEqual(spoken.slice(1), ["From Remote bot. Answer 100."]);
    // The same turn once more, after the chat was cleared.
    all = [{ kind: "message", role: "system", text: "Context cleared" }, ...tests];
    tell(5);
    await run(20);
    assert.deepEqual(spoken.slice(2), ["From Remote bot. 281 pass."]);
  });
});

test("writing the same words again in a long turn stops the reading", () => {
  const server = servers({ A: [remoteAgent("long")] });
  let all: RemoteRead["entries"] = [ask("continue"), ...Array.from({ length: 98 }, () => tool())];
  const tell = (rev: number, state: string) => {
    server.listed.A = [remoteAgent("long", rev)];
    server.reads.long = read(all.slice(-100), state);
  };
  tell(1, "working");
  return reader(server, 110_000_000, async ({ run, spoken, logs }) => {
    await run(15);
    all = [...all, say("A long remote answer.")];
    tell(2, "done");
    await run(20);
    assert.deepEqual(spoken, ["From Remote bot. A long remote answer."]);
    assert.equal(background.readingNow(), true);
    // "continue" again: the first one slides out of the read, which still holds one "continue".
    all = [...all, ask("continue")];
    tell(3, "working");
    await run(15);
    assert.equal(background.readingNow(), false);
    assert.ok(logs.includes("Speak to Me: stopped, the person replied"));
  });
});

test("a server taken out of the settings and added again does not read out what its chats said meanwhile", () => {
  let wanted = ["A"];
  const server = servers({ A: [remoteAgent("back")] });
  server.reads.back = read(turn("Old?", "Old."));
  return reader(
    server,
    120_000_000,
    async ({ run, spoken }) => {
      await run(15);
      server.listed.A = [remoteAgent("back", 2)];
      server.reads.back = read([...turn("Old?", "Old."), ...turn("First?", "Said while it was listed.")]);
      await run(20);
      assert.deepEqual(spoken, ["From Remote bot. Said while it was listed."]);
      background.stopReading();
      wanted = [];
      await run(10);
      server.listed.A = [remoteAgent("back", 3)];
      server.reads.back = read([...turn("Old?", "Old."), ...turn("First?", "Said while it was listed."), ...turn("Meanwhile?", "Said while the server was out.")]);
      wanted = ["A"];
      await run(30);
      assert.equal(spoken.length, 1);
      // From its next answer on it is read again.
      server.listed.A = [remoteAgent("back", 4)];
      server.reads.back = read([...turn("First?", "Said while it was listed."), ...turn("Meanwhile?", "Said while the server was out."), ...turn("Now?", "Said after.")]);
      await run(20);
      assert.deepEqual(spoken.slice(1), ["From Remote bot. Said after."]);
    },
    () => wanted,
  );
});

test("the same question and answer as before a server was taken out is read when it comes again after it is added back", () => {
  let wanted = ["A"];
  const tests = turn("run tests", "281 pass.");
  const cleared = { kind: "message", role: "system", text: "Context cleared" };
  const server = servers({ A: [remoteAgent("era")] });
  server.reads.era = read(turn("Old?", "Old."));
  const tell = (rev: number, entries: RemoteRead["entries"]) => {
    server.listed.A = [remoteAgent("era", rev)];
    server.reads.era = read(entries);
  };
  return reader(
    server,
    130_000_000,
    async ({ run, spoken }) => {
      await run(15);
      tell(2, [...turn("Old?", "Old."), ...tests]);
      await run(20);
      assert.deepEqual(spoken, ["From Remote bot. 281 pass."]);
      background.stopReading();
      // The server is out while the chat is cleared, and is added again: nothing to read yet.
      wanted = [];
      await run(10);
      tell(3, [cleared]);
      wanted = ["A"];
      await run(30);
      assert.equal(spoken.length, 1);
      tell(4, [cleared, ...tests]);
      await run(20);
      assert.deepEqual(spoken.slice(1), ["From Remote bot. 281 pass."]);
      background.stopReading();
      // And not a second time when the chat changes without a word.
      tell(5, [cleared, ...tests]);
      await run(20);
      assert.equal(spoken.length, 2);
    },
    () => wanted,
  );
});

test("a paired server's tidy-up and look around are marked as runs, and keep the ids they had", async () => {
  const { createHash } = await import("node:crypto");
  const runs = [
    "Tidy-up: tidy your memory using your chats since your last tidy-up.",
    "Look around: find what is waiting on your owner and suggest up to 5 next steps.",
  ];
  const sent = [...runs, "Tidy-up: 책상 정리해 줘"];
  const entries = sent.flatMap((text) => [{ kind: "message", role: "user", text }, { kind: "message", role: "assistant", text: "Done." }]);
  const replies = toReplies(chat, read(entries));
  assert.deepEqual(replies.map((r) => r.background === true), [true, true, false]);
  assert.deepEqual(replies.map((r) => r.quiet === true), [true, true, false]);
  assert.deepEqual(
    replies.map((r) => r.id),
    sent.map((text) => `${chat.id}:${createHash("sha256").update(`${text}\0Done.`).digest("hex").slice(0, 16)}`),
  );
  assert.equal(latestReplies(chat, read(entries.slice(0, 2)))[0].background, true);
});

test("reading table 13: a paired server's bot mail is an agent's and not read by itself; an item the person wrote on is", () => {
  const cases: [text: string, mail: boolean][] = [
    ["──── From: BOT:JUN (bot:jun) (status) ────\nSubject: Booked", true],
    ["[Orca: 2 messages, oldest first; a later message from the same sender may supersede an earlier one.]\n\n──── From: BOT:JUN (bot:jun) (status) ────", true],
    ["You have 1 orchestration message (msg_1). Run `orca orchestration check`.", true],
    ["You are working inside Orca, a multi-agent IDE.", true],
    ['──── From: ORCA:ITEMS (orca:items) (status) ────\nSubject: Orca checked back (item 7 "Trip")', true],
    ['──── From: ORCA:ITEMS (orca:items) (status) ────\nSubject: Your owner commented (item 7 "Trip")', false],
    ["What does ──── From: mean?", false],
  ];
  const replies = toReplies(chat, read(cases.flatMap(([text]) => [{ kind: "message", role: "user", text }, { kind: "message", role: "assistant", text: "Done." }])));
  assert.deepEqual(replies.map((r) => [r.fromAgent, r.quiet === true]), cases.map(([, mail]) => [mail, mail]));
});

const roomTurn = (rest: string) => `You are responding in the shared group "Trip" as "Mina".\n\n<quoted_room_history>\n[]\n</quoted_room_history>\n\n${rest}Original human instruction (room message 1f0c):\nWhere do we eat?`;
const memberCall = roomTurn("Jun mentioned you with @Mina in its reply, asking you to take a turn.\n\n");

test("a paired server's group turn is quiet when another member asked for it, not for the person's words", () => {
  const replies = [roomTurn(""), memberCall].map((text) => toReplies(chat, read(turn(text, "Done.")))[0]);
  assert.deepEqual(replies.map((r) => [r.fromAgent, r.quiet === true]), [[false, false], [false, true]]);
});

test("on a paired server mail, a member's call and a run of Orca's are not the person writing, but still count as turns", () => {
  const said = (text: string) => [{ kind: "message", role: "user", text }, { kind: "message", role: "assistant", text: "Done." }];
  const entries = said("Hi");
  const first = follow(chat, read(entries));
  entries.push(...[memberCall, "──── From: BOT:JUN (bot:jun) (status) ────\nSubject: Booked", "Tidy-up: tidy your memory"].flatMap(said));
  const second = follow(chat, read(entries), first);
  assert.equal(second.told, first.told);
  const slid = read([...entries.slice(4), ...said("And then?")]);
  const third = follow(chat, slid, second);
  assert.deepEqual([slid.before, third.told], [2, second.told + 1]);
});

const remoteMail = "──── From: BOT:JUN (bot:jun) (status) ────\nSubject: Booked";
const quietLater: [name: string, text: string, seconds: number, heard?: string][] = [
  ["mail 1 s after it", remoteMail, 1, "Noted."],
  ["mail 9 s after it", remoteMail, 9],
  ["mail 25 s after it", remoteMail, 25],
  ["another member's call 1 s after it", memberCall, 1],
  ["another member's call 5 s after it", memberCall, 5],
];
for (const [i, [name, text, seconds, heard]] of quietLater.entries())
  test(`a paired server's answer to the person is read once and to its end: ${name}`, () => {
    const id = `later-${i}`;
    const server = servers({ A: [remoteAgent(id)] });
    let entries: RemoteRead["entries"] = turn("Hi", "Old.");
    let rev = 1;
    const write = (more: RemoteRead["entries"], state: string) => {
      entries = [...entries, ...more];
      server.reads[id] = read(entries, state);
      server.listed.A = [{ ...remoteAgent(id, ++rev), state }];
    };
    server.reads[id] = read(entries);
    return reader(server, 400_000_000 + i * 1_000_000, async ({ run, spoken }) => {
      await run(25);
      write([ask("How many?")], "working");
      await run(15);
      write([say("Three are left.")], "done");
      await run(seconds);
      write([{ kind: "message", role: "user", text }], "working");
      // It does not wait for the other's turn to end.
      await run(40);
      assert.deepEqual(spoken, ["From Remote bot. Three are left."]);
      write([say("Noted.")], "done");
      await run(25);
      assert.equal(spoken.length, 1);
      assert.equal(background.readingNow(), true);
      // That one over, the other's is heard only when it is mail that may have joined the turn.
      background.stopReading();
      await run(25);
      assert.deepEqual(spoken.slice(1), heard ? [`From Remote bot. ${heard}`] : []);
      background.stopReading();
      // The person's message slides out of the read while the agent works on for the other: nothing is read again.
      entries = entries.slice(3);
      write([tool()], "working");
      await run(25);
      assert.equal(spoken.length, heard ? 2 : 1);
    });
  });

test("a paired server's turn that mail joins is still answered aloud, and its progress note is not read as the answer", () => {
  const server = servers({ A: [remoteAgent("joined")] });
  const asked = [...turn("Hi", "Old."), ask("How many?"), say("Let me look."), tool()];
  const mailed = [...asked, ask(remoteMail)];
  server.reads.joined = read(turn("Hi", "Old."));
  return reader(server, 410_000_000, async ({ run, spoken }) => {
    await run(25);
    for (const [i, entries] of [asked, mailed].entries()) {
      server.reads.joined = read(entries, "working");
      server.listed.A = [{ ...remoteAgent("joined", i + 2), state: "working" }];
      await run(20);
    }
    assert.deepEqual(spoken, []);
    server.reads.joined = read([...mailed, say("Three are left.")]);
    server.listed.A = [remoteAgent("joined", 4)];
    await run(25);
    assert.deepEqual(spoken, ["From Remote bot. Three are left."]);
  });
});

type Write = [more: RemoteRead["entries"], state: string, seconds: number, slid?: number];
const mailed = ask(remoteMail);
const asked: Write = [[ask("How many?")], "working", 15];
const mailJoins: [name: string, writes: Write[], heard: string[]][] = [
  ["a note read before the mail came", [asked, [[say("Let me look.")], "working", 15], [[mailed], "working", 25], [[tool(), say("Three are left.")], "done", 25]], ["Let me look.", "Three are left."]],
  ["a note not read before the mail came", [asked, [[say("Let me look.")], "working", 1], [[mailed], "working", 25], [[tool(), say("Three are left.")], "done", 25]], ["Let me look.", "Three are left."]],
  ["an answer of many lines not read before the mail came", [asked, [[say("Three are left.\n\nAll red.")], "done", 1], [[mailed], "working", 25], [[tool(), say("Noted.")], "done", 25]], ["Three are left. All red."]],
  ["an answer read before the server said it was done", [asked, [[say("Three are left.\n\nAll red.")], "working", 15], [[mailed], "working", 25]], ["Three are left. All red."]],
  ["mail answered with silence at once", [asked, [[say("Three are left.")], "working", 1], [[mailed, say("NO_REPLY")], "done", 25]], ["Three are left."]],
  ["the person's message slides out while the agent works on", [asked, [[say("Let me look.")], "working", 15], [[mailed], "working", 25], [[tool()], "working", 25, 3]], ["Let me look."]],
  ["a one-line answer, and mail answered before it is read", [asked, [[say("Three are left.")], "working", 1], [[mailed, say("Noted.")], "done", 25], [[], "done", 25]], ["Three are left.", "Noted."]],
  ["a command seen to end", [[[ask("/compact")], "working", 15], [[], "done", 15], [[mailed], "working", 15], [[tool(), say("Noted.")], "done", 25]], []],
  ["a command not seen to end", [[[ask("/compact")], "working", 15], [[mailed], "working", 15], [[tool(), say("Noted.")], "done", 25]], []],
  ["a turn the person stopped", [[[ask("How many?"), tool()], "working", 15], [[], "done", 15], [[mailed], "working", 15], [[tool(), say("Noted.")], "done", 25]], []],
];
for (const [i, [name, writes, heard]] of mailJoins.entries())
  test(`a paired server's mail after the person's message: ${name}`, () => {
    const id = `joins-${i}`;
    const server = servers({ A: [remoteAgent(id)] });
    let entries: RemoteRead["entries"] = turn("Hi", "Old.");
    server.reads[id] = read(entries);
    return reader(server, 420_000_000 + i * 1_000_000, async ({ run, spoken }) => {
      await run(25);
      for (const [n, [more, state, seconds, slid = 0]] of writes.entries()) {
        entries = [...entries, ...more].slice(slid);
        server.reads[id] = read(entries, state);
        server.listed.A = [{ ...remoteAgent(id, n + 2), state }];
        await run(seconds);
        background.stopReading();
      }
      // The person's message slides out of the read: what was read is not read again.
      server.reads[id] = read(entries.slice(3));
      server.listed.A = [remoteAgent(id, 99)];
      await run(25);
      assert.deepEqual(spoken, heard.map((text) => `From Remote bot. ${text}`));
    });
  });

test("a paired server's mail that grows while the answer before it is read is read once", () => {
  const server = servers({ A: [remoteAgent("grows")] });
  server.reads.grows = read(turn("Hi", "Old."));
  return reader(server, 430_000_000, async ({ run, spoken }) => {
    await run(25);
    const one = [...turn("Hi", "Old."), ask("How many?"), say("Three are left."), mailed, say("Noted.")];
    for (const [i, entries] of [one, [...one, say("All good.")]].entries()) {
      server.reads.grows = read(entries);
      server.listed.A = [remoteAgent("grows", i + 2)];
      await run(25);
    }
    background.stopReading();
    await run(5);
    background.stopReading();
    await run(5);
    assert.deepEqual(spoken, ["From Remote bot. Three are left.", "From Remote bot. Noted. All good."]);
  });
});

test("a paired server's memory tidy-up stays quiet after a turn that was cut short, and so does mail after a bot's", () => {
  const entries = [ask("How many?"), tool(), ...turn("Tidy-up: tidy your memory", "Done.")];
  assert.equal(toReplies(chat, read(entries))[0].quiet, true);
  assert.equal(toReplies(chat, read([ask(remoteMail), tool(), ...turn(remoteMail, "Done.")]))[0].quiet, true);
});
