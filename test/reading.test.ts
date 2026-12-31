import assert from "node:assert/strict";
import { mkdtempSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test, type TestContext } from "node:test";
import type { Reply } from "../src/replies.ts";
import type { Look, Place } from "../src/sources/chat.ts";

// The modules keep their settings in Orca's data folder; point it and the temp folder at empty ones before loading them.
process.env.TEMP = process.env.TMP = process.env.TMPDIR = process.env.APPDATA = process.env.ORCA_USER_DATA_PATH = mkdtempSync(join(tmpdir(), "speak-to-me-reading-"));
const { conversations, lastAsked, replies, revisions } = await import("../src/sources/chat.ts");
const background = await import("../src/background.ts");
const { DatabaseSync } = (await import("node:sqlite" as string)) as typeof import("node:sqlite");

/** A chat journal as Orca keeps it, written a row at a time; each write moves the chat's revision. */
function journal(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "speak-to-me-journal-"));
  const before = process.env.ORCA_USER_DATA_PATH;
  process.env.ORCA_USER_DATA_PATH = dir;
  const db = new DatabaseSync(join(dir, "agent-session-domain.db"));
  t.after(() => {
    db.close();
    process.env.ORCA_USER_DATA_PATH = before;
  });
  db.exec(`CREATE TABLE agent_session_records (session_id TEXT PRIMARY KEY, record_json TEXT);
    CREATE TABLE journal_chat_state (session_id TEXT PRIMARY KEY, epoch TEXT, last_sequence INTEGER, last_activity_at INTEGER);
    CREATE TABLE journal_items (session_id TEXT, epoch TEXT, item_id TEXT, kind TEXT, message_role TEXT, assistant_prose INTEGER,
    lifecycle_state TEXT, payload_json TEXT, hidden INTEGER, root INTEGER, sequence INTEGER, sequence_index INTEGER, ordinal INTEGER, prompt INTEGER,
    PRIMARY KEY (session_id, epoch, item_id))`);
  let n = 0;
  const chat = (id: string, activity = 1) => {
    db.prepare("INSERT INTO agent_session_records VALUES (?, ?)").run(id, JSON.stringify({ conversationName: id }));
    db.prepare("INSERT INTO journal_chat_state VALUES (?, 'e', 0, ?)").run(id, activity);
  };
  const row = (session: string, kind: string, role: string | null, prose: number, body: object, item = `i${n + 1}`, epoch = "e") => {
    n++;
    db.prepare("INSERT INTO journal_items VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 0, 1, ?, 0, ?, ?)").run(session, epoch, item, kind, role, prose, JSON.stringify({ observedAt: n * 1_000, body }), n, n, role === "user" ? 1 : 0);
    db.prepare("UPDATE journal_chat_state SET last_sequence = ? WHERE session_id = ?").run(n, session);
    return item;
  };
  const text = (value: string) => [{ type: "text", text: value }];
  return {
    db,
    chat,
    person: (s: string, value: string, item?: string, epoch?: string) => row(s, "message", "user", 0, { blocks: text(value) }, item, epoch),
    mail: (s: string, value: string) => row(s, "message", "user", 0, { blocks: text(value), from: { id: "bot:other" } }),
    says: (s: string, value: string, epoch?: string) => row(s, "message", "assistant", 1, { blocks: text(value) }, undefined, epoch),
    tool: (s: string) => row(s, "tool-call", null, 0, {}),
    turn: (s: string, state: string, item?: string) => row(s, "turn", null, 0, { state }, item),
  };
}

const answers = (list: Reply[]) => list.map((r) => r.answer);
/** What the reader goes by, for comparing a short read with the end of a full one. */
const decided = (list: Reply[]) => list.map((r) => [r.id, r.ready, r.done, r.idle, r.notes, r.answer]);
const tailOfFull = async (look: Look) => {
  const full = await replies("S", "e");
  const some = await replies("S", "e", 30, look);
  assert.deepEqual(decided(some), decided(full.slice(full.length - some.length)));
  return some;
};

test("the reader reads from the person's second-to-last message, the panel still sees all", async (t) => {
  const j = journal(t);
  j.chat("S");
  for (const n of [1, 2, 3, 4]) (j.person("S", `Question ${n}`), j.says("S", `Answer ${n}`), j.turn("S", "completed"));
  j.mail("S", "A report");
  j.says("S", "Noted");
  const look: Look = { since: 1_000_000 };
  assert.deepEqual(answers(await tailOfFull(look)), ["Answer 3", "Answer 4", "Noted"]);
  assert.equal((await replies("S", "e")).length, 5);
  // A look later goes on from where the first one said.
  assert.deepEqual(answers(await tailOfFull({ since: look.since, from: look.next })), ["Answer 4", "Noted"]);
});

test("a chat first seen is read back to everything asked since the reader started", async (t) => {
  const j = journal(t);
  j.chat("S");
  for (const n of [1, 2, 3, 4, 5]) (j.person("S", `Question ${n}`), j.says("S", `Answer ${n}`), j.turn("S", "completed"));
  // Questions 3 to 5 were asked after the reader started (question 2 is at 4_000).
  assert.deepEqual(answers(await tailOfFull({ since: 4_000 })), ["Answer 2", "Answer 3", "Answer 4", "Answer 5"]);
});

test("a reply finished after the person wrote again, twice at once, is still read", async (t) => {
  const j = journal(t);
  j.chat("S");
  j.person("S", "Old");
  j.says("S", "Old answer");
  j.turn("S", "completed");
  j.person("S", "Go");
  j.turn("S", "running", "work");
  const look: Look = { since: 1_000_000 };
  await replies("S", "e", 30, look);
  // Before the next look: the answer, and two queued messages.
  j.says("S", "Done");
  j.person("S", "And this");
  j.person("S", "And that");
  const next = await tailOfFull({ since: look.since, from: look.next });
  assert.ok(next.some((r) => r.answer === "Done" && r.ready));
});

for (const later of [1, 2, 3]) test(`text that fills in after the person wrote again ${later} times is still read`, async (t) => {
  const j = journal(t);
  j.chat("S");
  j.person("S", "Old");
  j.says("S", "Old answer");
  j.turn("S", "completed");
  j.person("S", "Go");
  j.turn("S", "running");
  j.db.exec("INSERT INTO journal_items VALUES ('S', 'e', 'late', 'message', 'assistant', 0, NULL, '{}', 0, 1, 5, 1, 0, 0)");
  for (let n = 0; n < later; n++) (j.person("S", `And this ${n}`), j.turn("S", "running"));
  // Asked since the reader started: the first look reads it.
  const look: Look = { since: 3_500 };
  await replies("S", "e", 30, look);
  j.db.exec(`UPDATE journal_items SET assistant_prose = 1, payload_json = '{"body":{"blocks":[{"type":"text","text":"Late"}]}}' WHERE item_id = 'late'`);
  assert.ok(answers(await tailOfFull({ since: look.since, from: look.next })).includes("Late"));
});

// A blank answer that never fills: left behind once its turn ended, or once a later answer is there.
for (const why of ["its turn ended", "a later answer came"]) test(`a reply with no text is not waited for when ${why}`, async (t) => {
  const j = journal(t);
  j.chat("S");
  j.person("S", "Go");
  j.turn("S", why === "its turn ended" ? "interrupted" : "running");
  j.db.exec("INSERT INTO journal_items VALUES ('S', 'e', 'late', 'message', 'assistant', 0, NULL, '{}', 0, 1, 2, 1, 0, 0)");
  if (why === "a later answer came") j.says("S", "Next");
  for (const q of ["Two", "Three", "Four"]) (j.person("S", q), j.turn("S", "running"));
  const look: Look = { since: 1_500 };
  await replies("S", "e", 30, look);
  assert.ok(look.next![0] > 2, `${look.next}`);
});

test("a turn item under an earlier prompt still says the agent is working", async (t) => {
  const j = journal(t);
  j.chat("S");
  j.person("S", "One");
  j.says("S", "First");
  j.turn("S", "running");
  for (const q of ["Two", "Three", "Four"]) (j.person("S", q), j.says("S", `${q}?`));
  const some = await tailOfFull({ since: 1_000_000, from: [9, 0, 9] });
  assert.equal(some.at(-1)!.idle, false);
});

test("a turn longer than 3000 rows keeps the message it answers", async (t) => {
  const j = journal(t);
  // As in Orca: the newest turn is found by its kind, without opening the rows of the turn.
  j.db.exec("CREATE INDEX journal_items_kind ON journal_items(session_id, epoch, kind, ordinal) WHERE hidden=0");
  j.chat("S");
  j.person("S", "One");
  j.says("S", "First");
  j.turn("S", "completed");
  const long = j.person("S", "Long");
  j.turn("S", "running");
  j.db.exec("BEGIN");
  for (let i = 0; i < 3_100; i++) j.tool("S");
  j.db.exec("COMMIT");
  j.says("S", "Still going");
  const look: Look = { since: 1_000_000 };
  // The panel reads without a look, and must name the reply the same.
  for (const l of [undefined, look, { since: look.since, get from() { return look.next; } } as Look]) {
    const last = (await replies("S", "e", 30, l)).at(-1)!;
    assert.deepEqual([last.id, last.answer], [`chat:S:${long}`, "Still going"]);
    assert.ok(last.at > 0);
  }
  // Without a look the older reply is read only when the panel has room for it.
  assert.equal((await replies("S", "e", 1)).length, 1);
  assert.equal((await replies("S", "e")).length, 2);
  // A message sent while it works joins the running turn: its item stays above, 3000 rows and more away.
  j.person("S", "And this");
  j.db.exec("BEGIN");
  for (let i = 0; i < 3_100; i++) j.tool("S");
  j.db.exec("COMMIT");
  j.says("S", "Progress note");
  for (const l of [undefined, { since: look.since, from: look.next } as Look]) {
    const last = (await replies("S", "e", 30, l)).at(-1)!;
    assert.deepEqual([last.answer, last.idle, last.ready], ["Progress note", false, false]);
  }
  const asked: string[] = [];
  const { prepare } = DatabaseSync.prototype;
  t.mock.method(DatabaseSync.prototype, "prepare", function (this: InstanceType<typeof DatabaseSync>, sql: string) {
    asked.push(sql);
    return prepare.call(this, sql);
  });
  const closed = t.mock.method(DatabaseSync.prototype, "close");
  await replies("S", "e", 30, { since: look.since, from: look.next });
  assert.ok(asked.some((q) => q.includes("INDEXED BY journal_items_kind")) && !asked.some((q) => q.includes("kind = 'turn' ORDER BY sequence")), asked.join("\n"));
  // One connection for all of them: each new one reads the schema again.
  assert.equal(closed.mock.callCount(), 1);
});

test("the panel reads on when the running turn's item stands above the first message it took", async (t) => {
  const j = journal(t);
  j.chat("S");
  j.person("S", "One");
  j.db.exec("BEGIN");
  for (let i = 0; i < 300; i++) j.tool("S");
  j.turn("S", "running");
  for (let n = 0; n < 35; n++) (j.person("S", `Question ${n}`), j.says("S", `Answer ${n}`));
  j.db.exec("COMMIT");
  const last = (await replies("S", "e")).at(-1)!;
  assert.deepEqual([last.answer, last.idle, last.ready], ["Answer 34", false, false]);
});

test("the panel looks further back until it has its replies", async (t) => {
  const j = journal(t);
  j.chat("S");
  for (const n of [1, 2, 3]) (j.person("S", `Question ${n}`), j.says("S", `Answer ${n}`), j.turn("S", "completed"));
  // Messages with no reply do not count.
  for (const n of [4, 5, 6, 7]) (j.person("S", `Question ${n}`), j.turn("S", "interrupted"));
  assert.deepEqual(answers(await replies("S", "e", 2)), ["Answer 2", "Answer 3"]);
});

test("a reply the reader still holds is read however far back it is", async (t) => {
  const j = journal(t);
  j.chat("S");
  const held = j.person("S", "Held");
  j.says("S", "Held answer");
  for (const n of [1, 2, 3]) (j.person("S", `Question ${n}`), j.says("S", `Answer ${n}`), j.turn("S", "completed"));
  const from: Place = [9, 0, 9];
  assert.ok(!answers(await tailOfFull({ since: 0, from })).includes("Held answer"));
  assert.ok(answers(await tailOfFull({ since: 0, from, keep: [held, "gone"] })).includes("Held answer"));
});

test("nothing is read while Orca's database is not written, and a write is seen", async (t) => {
  const j = journal(t);
  j.chat("S");
  j.person("S", "One");
  const past = new Date(Date.now() - 60_000);
  utimesSync(join(process.env.ORCA_USER_DATA_PATH!, "agent-session-domain.db"), past, past);
  const first = await revisions();
  assert.equal(await revisions(), first);
  j.says("S", "Answer");
  assert.equal((await revisions()).get("S"), "e:2");
});

test("a write that only the WAL file shows is seen", async (t) => {
  const j = journal(t);
  j.db.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0");
  j.chat("S");
  j.person("S", "One");
  const db = join(process.env.ORCA_USER_DATA_PATH!, "agent-session-domain.db");
  const past = new Date(Date.now() - 60_000);
  for (const file of [db, `${db}-wal`]) utimesSync(file, past, past);
  assert.equal((await revisions()).get("S"), "e:1");
  j.says("S", "Answer");
  assert.equal((await revisions()).get("S"), "e:2");
});

test("files written within the last second are read again, their time and size telling nothing yet", async (t) => {
  const j = journal(t);
  j.chat("S");
  j.person("S", "One");
  const db = join(process.env.ORCA_USER_DATA_PATH!, "agent-session-domain.db");
  const now = new Date();
  utimesSync(db, now, now);
  assert.equal((await revisions()).get("S"), "e:1");
  j.db.exec("UPDATE journal_chat_state SET last_sequence = 2");
  utimesSync(db, now, now);
  assert.equal((await revisions()).get("S"), "e:2");
});

test("the chat list looks into a journal again only when its revision moved", async (t) => {
  const j = journal(t);
  j.chat("A", 2);
  j.chat("B", 1);
  for (const s of ["A", "B"]) (j.person(s, "Go"), j.says(s, "Here"));
  const asked = async () => (await conversations()).map((c) => [c.id, c.askedAt, c.title]);
  assert.deepEqual(await asked(), [["chat:A", 1_000, "A"], ["chat:B", 3_000, "B"]]);
  // Changed behind the journal's back, so reading it again would show: it is not read again.
  j.db.exec(`UPDATE journal_items SET payload_json = json_set(payload_json, '$.observedAt', 9) WHERE prompt = 1`);
  j.db.exec(`UPDATE agent_session_records SET record_json = '{"conversationName":"Renamed"}' WHERE session_id = 'A'`);
  assert.deepEqual(await asked(), [["chat:A", 1_000, "Renamed"], ["chat:B", 3_000, "B"]]);
  // The chat that moved is read again, the other one is not.
  j.says("B", "More");
  assert.deepEqual(await asked(), [["chat:A", 1_000, "Renamed"], ["chat:B", 9, "B"]]);
  // A journal started over.
  j.db.exec("UPDATE journal_chat_state SET epoch = 'f' WHERE session_id = 'A'");
  assert.deepEqual((await conversations()).map((c) => c.id), ["chat:B"]);
  j.person("A", "Again", undefined, "f");
  j.says("A", "Yes", "f");
  assert.deepEqual((await conversations()).map((c) => [c.id, c.epoch]), [["chat:A", "f"], ["chat:B", "e"]]);
  // A deleted chat.
  j.db.exec("DELETE FROM journal_chat_state WHERE session_id = 'A'");
  assert.deepEqual((await conversations()).map((c) => c.id), ["chat:B"]);
});

test("chats with no reply do not take a place in the list", async (t) => {
  const j = journal(t);
  for (const [i, s] of ["E1", "E2", "E3", "A", "B", "C"].entries()) j.chat(s, 100 - i);
  for (const s of ["E1", "E2", "E3"]) j.person(s, "Go");
  for (const s of ["A", "B", "C"]) (j.person(s, "Go"), j.says(s, "Here"));
  assert.deepEqual((await conversations(2)).map((c) => c.id), ["chat:A", "chat:B"]);
});

/** Starts a reader with auto-read on, under mocked time; `run` lets that many seconds pass. */
function listen(reader: typeof background, deps: Partial<Parameters<typeof background.start>[0]>) {
  mock.timers.enable({ apis: ["setInterval", "Date"], now: 1_000_000 });
  const spoken: string[] = [];
  const speak = (...said: unknown[]) => (spoken.push(JSON.stringify(said)), new Promise(() => {}));
  const quiet = { lastAsked: async () => 0, pulse: async () => ({ conversationId: null, fingerprint: "" }), replies: async () => [], log: () => {} };
  reader.start({ ...quiet, chatReplies: (id: string, e: string, look?: Look) => replies(id, e, 30, look), speak, synth: speak, ...deps } as never);
  reader.panelPulse(false, { autoRead: true, wanted: "current", include: "answer", rules: {}, voice: "en-US-AvaNeural", rate: "+0%", pitch: "+0Hz", volume: "+0%" } as never);
  const run = async (seconds: number) => {
    for (let i = 0; i < seconds; i++) {
      mock.timers.tick(1_000);
      for (let k = 0; k < 200; k++) await new Promise((resolve) => setImmediate(resolve));
    }
  };
  const stop = () => (reader.stop(), mock.timers.reset());
  return { spoken, run, stop };
}

test("going back in a chat does not read an old answer the first look left out", async (t) => {
  for (const way of ["hidden", "deleted", "new epoch"]) {
    // A reader of its own each time: what it has seen and is reading stays in the module.
    const reader = (await import(`../src/background.ts?${encodeURIComponent(way)}` as string)) as typeof background;
    const j = journal(t);
    j.chat("S");
    for (const n of [1, 2, 3, 4, 5, 6]) (j.person("S", `Question ${n}`), j.says("S", `Answer ${n}`), j.turn("S", "completed"));
    let revision = 1;
    let epoch = "e";
    const { spoken, run, stop } = listen(reader, {
      chats: async () => [{ id: "chat:S", epoch, title: "S" }],
      revisions: async () => new Map([["S", `${revision}`]]),
    });
    try {
      await run(2);
      // Back to before the fourth question.
      if (way === "hidden") j.db.exec("UPDATE journal_items SET hidden = 1 WHERE sequence >= 10");
      else if (way === "deleted") j.db.exec("DELETE FROM journal_items WHERE sequence >= 10");
      else {
        j.db.exec("DELETE FROM journal_items WHERE sequence >= 10; UPDATE journal_items SET epoch = 'f'");
        epoch = "f";
      }
      revision = 2;
      await run(8);
      assert.equal(spoken.length, 0, `${way}: ${spoken}`);
      // What is asked after that is read.
      j.person("S", "Something new", undefined, epoch);
      if (epoch === "e") j.says("S", "A new answer");
      else j.says("S", "A new answer", epoch);
      revision = 3;
      await run(8);
      assert.ok(spoken.some((s) => s.includes("A new answer")), `${way}: ${spoken}`);
      assert.ok(!spoken.some((s) => /Answer \d/.test(s)), way);
    } finally {
      stop();
    }
  }
});

test("the answer to a turn longer than 3000 rows is read aloud", async (t) => {
  for (const way of ["older questions", "mail while it waits"]) {
    const reader = (await import(`../src/background.ts?long-${encodeURIComponent(way)}` as string)) as typeof background;
    const j = journal(t);
    j.chat("S");
    if (way === "older questions") for (const n of [1, 2, 3, 4]) (j.person("S", `Question ${n}`), j.says("S", `Answer ${n}`), j.turn("S", "completed"));
    else (j.person("S", "Long"), j.turn("S", "running", "t1"));
    let revision = 1;
    const { spoken, run, stop } = listen(reader, {
      chats: async () => [{ id: "chat:S", epoch: "e", title: "S" }],
      revisions: async () => new Map([["S", `${revision}`]]),
    });
    try {
      await run(2);
      if (way === "older questions") (j.person("S", "Long"), j.turn("S", "running", "t1"));
      j.db.exec("BEGIN");
      for (let i = 0; i < 3_100; i++) j.tool("S");
      j.db.exec("COMMIT");
      j.says("S", "All finished");
      j.db.exec(`UPDATE journal_items SET payload_json = json_set(payload_json, '$.body.state', 'completed') WHERE item_id = 't1'`);
      revision = 2;
      await run(1);
      if (way !== "older questions") (j.mail("S", "From another agent"), j.turn("S", "running"), (revision = 3));
      await run(8);
      assert.ok(spoken.some((s) => s.includes("All finished")), `${way}: ${spoken}`);
    } finally {
      stop();
    }
  }
});

for (const late of [false, true]) test(`an answer with no message before it is still read after mail comes in ${late ? "before its text" : "while it waits"}`, async (t) => {
  const reader = (await import(`../src/background.ts?head${late}` as string)) as typeof background;
  const j = journal(t);
  j.chat("S");
  let revision = 1;
  const { spoken, run, stop } = listen(reader, {
    chats: async () => [{ id: "chat:S", epoch: "e", title: "S" }],
    revisions: async () => new Map([["S", `${revision}`]]),
  });
  try {
    await run(2);
    const item = j.says("S", "Hello first");
    if (late) j.db.exec(`UPDATE journal_items SET assistant_prose = 0 WHERE item_id = '${item}'`);
    (j.turn("S", late ? "running" : "completed"), (revision = 2));
    await run(1);
    (j.mail("S", "From another agent"), j.turn("S", "running"), (revision = 3));
    await run(1);
    if (late) (j.db.exec(`UPDATE journal_items SET assistant_prose = 1 WHERE item_id = '${item}'`), (revision = 4));
    await run(8);
    assert.ok(spoken.some((s) => s.includes("Hello first")), `${spoken}`);
  } finally {
    stop();
  }
});

test("an unfinished chat is read again only when its revision moves, unless it is remote", async () => {
  for (const id of ["chat:S", "remote:server:S"]) {
    const reader = (await import(`../src/background.ts?again-${encodeURIComponent(id)}` as string)) as typeof background;
    let revision = 1;
    let reads = 0;
    const working: Reply = { id: `${id}:i1`, conversationId: id, at: 2_000_000, prompt: "Hi", fromAgent: false, answer: "Working.", full: "Working.", done: false, idle: false, ready: false };
    const { run, stop } = listen(reader, {
      chats: async () => [{ id, epoch: "e", title: "S" }],
      revisions: async () => new Map([[id.startsWith("remote:") ? id : "S", `${revision}`]]),
      chatReplies: async () => (reads++, [working]),
    });
    try {
      await run(5);
      if (id.startsWith("remote:")) assert.ok(reads >= 4, `${reads}`);
      else {
        assert.equal(reads, 1);
        revision = 2;
        await run(3);
        assert.equal(reads, 2);
      }
    } finally {
      stop();
    }
  }
});

test("the reader tells each look where the last one got to and what it holds", async () => {
  let revision = 1;
  let epoch = "e";
  let list: Reply[] = [];
  const looks: Look[] = [];
  const answer: Reply = { id: "chat:S:i7", conversationId: "chat:S", at: 2_000_000, prompt: "Hi", fromAgent: false, answer: "Hello.", full: "Hello.", done: true, idle: true, ready: true };
  const { run, stop } = listen(background, {
    chats: async () => [{ id: "chat:S", epoch, title: "S" }],
    revisions: async () => new Map([["S", `${revision}`]]),
    chatReplies: async (_id, _epoch, look) => {
      looks.push({ ...look! });
      look!.next = [revision, 0, 0];
      return list;
    },
    replies: async () => list,
    speak: () => new Promise<never>(() => {}),
    synth: () => new Promise<never>(() => {}),
  });
  try {
    await run(1);
    assert.equal(looks[0].from, undefined);
    assert.ok(looks[0].since > 0);
    list = [answer];
    revision = 2;
    await run(1);
    assert.deepEqual(looks[1].from, [1, 0, 0]);
    // It waits to be read: a later look, and the one right before reading it, hold on to it.
    revision = 3;
    await run(1);
    assert.deepEqual(looks.at(-1)!.keep, ["i7"]);
    const scans = looks.length;
    await run(4);
    assert.ok(looks.length > scans);
    assert.deepEqual(looks.at(-1)!.keep, ["i7"]);
    // A journal started over is looked at like a new one.
    epoch = "f";
    await run(6);
    revision = 4;
    await run(1);
    assert.ok(looks.some((look, i) => i > scans && look.from === undefined));
  } finally {
    stop();
  }
});

test("the list and the last asked time go by the newest message, sent into a running turn or not", async (t) => {
  const j = journal(t);
  j.chat("S");
  // More than the newest few that are asked for their time.
  for (let n = 0; n < 13; n++) (j.person("S", `Question ${n}`), j.says("S", `Answer ${n}`));
  const [row] = j.db.prepare("SELECT max(sequence) AS n FROM journal_items WHERE prompt = 1").all() as { n: number }[];
  assert.equal((await conversations())[0].askedAt, row.n * 1_000);
  const steered = j.person("S", "And this");
  j.db.prepare("UPDATE journal_items SET prompt = 0 WHERE item_id = ?").run(steered);
  assert.equal(await lastAsked("S"), (row.n + 2) * 1_000);
});

test("a long chat is read newest first: the panel by steps, the last asked time through the person's messages", async (t) => {
  const j = journal(t);
  j.db.exec(`CREATE INDEX journal_items_visible_position ON journal_items(session_id, epoch, sequence, sequence_index, ordinal) WHERE hidden=0;
    CREATE INDEX journal_items_user_message ON journal_items(session_id, epoch, ordinal) WHERE hidden=0 AND kind='message' AND message_role='user'`);
  j.chat("S");
  j.person("S", "One");
  j.db.exec("BEGIN");
  for (let i = 0; i < 1_000; i++) j.tool("S");
  j.db.exec("COMMIT");
  j.says("S", "Done");
  const asked: string[] = [];
  const { prepare } = DatabaseSync.prototype;
  t.mock.method(DatabaseSync.prototype, "prepare", function (this: InstanceType<typeof DatabaseSync>, sql: string) {
    asked.push(sql);
    return prepare.call(this, sql);
  });
  assert.equal(await lastAsked("S"), 1_000);
  // Not the probe `query` makes first in a fresh process.
  const sql = asked.find((q) => q.includes("observedAt"))!;
  const plan = prepare.call(j.db, `EXPLAIN QUERY PLAN ${sql}`).all(...Array(sql.split("?").length - 1).fill("S")).map((r) => String(r.detail));
  assert.ok(plan.some((line) => line.includes("journal_items_user_message")) && !plan.some((line) => line.includes("visible_position")), plan.join("; "));
  asked.length = 0;
  await replies("S", "e");
  assert.ok(asked.every((q) => /LIMIT \d+|^SELECT 1$/.test(q)), asked.join("\n"));
});

test("a chat whose epoch the list learns late is read again", async (t) => {
  const reader = (await import("../src/background.ts?late-epoch" as string)) as typeof background;
  const j = journal(t);
  j.chat("S");
  let revision = 1;
  let epoch = "e";
  const { spoken, run, stop } = listen(reader, {
    chats: async () => [{ id: "chat:S", epoch, title: "S" }],
    revisions: async () => new Map([["S", `${revision}`]]),
  });
  try {
    await run(2);
    // Started over: the revision shows it before the list does.
    j.person("S", "Again", undefined, "f");
    j.says("S", "Said after starting over", "f");
    revision = 2;
    await run(1);
    epoch = "f";
    await run(12);
    assert.ok(spoken.some((s) => s.includes("Said after starting over")), `${spoken}`);
  } finally {
    stop();
  }
});

for (const later of [0, 2]) test(`replies found unfinished right before reading, one after another, are each read once, ${later} messages later`, async (t) => {
  const reader = (await import(`../src/background.ts?unfinished${later}` as string)) as typeof background;
  const j = journal(t);
  j.chat("S");
  (j.person("S", "Before"), j.says("S", "Old answer"), j.turn("S", "completed"));
  let revision = 1;
  const looks = new Map<string, number>();
  const froms: unknown[] = [];
  const { spoken, run, stop } = listen(reader, {
    chats: async () => [{ id: "chat:S", epoch: "e", title: "S" }],
    revisions: async () => new Map([["S", `${revision}`]]),
    chatReplies: async (id: string, e: string, look?: Look) =>
      (froms.push(look?.from), await replies(id, e, 30, look)).map((r) => {
        looks.set(r.answer, (looks.get(r.answer) ?? 0) + 1);
        // The second look at a reply is the one made right before it is read.
        return looks.get(r.answer) === 2 ? { ...r, ready: false, done: false, idle: false } : r;
      }),
  });
  try {
    await run(2);
    for (const answer of ["First reply", "Second reply"]) {
      (j.person("S", "Go"), j.says("S", answer), j.turn("S", "completed"));
      for (let n = 0; n < later; n++) (j.mail("S", `Mail ${n}`), j.turn("S", "completed"));
      revision++;
      await run(12);
      reader.skip();
    }
    // The chat moves again: nothing read before is read a second time.
    j.mail("S", "More mail");
    revision++;
    await run(12);
    const times = (answer: string) => spoken.filter((s) => s.includes(answer)).length;
    assert.deepEqual(["First reply", "Second reply", "Old answer"].map(times), [1, 1, 0], `${spoken}`);
    // Only the first look reads from the start: putting a reply back does not.
    assert.ok(froms.slice(1).every(Boolean), JSON.stringify(froms));
  } finally {
    stop();
  }
});
