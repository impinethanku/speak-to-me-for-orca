import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test, type TestContext } from "node:test";
import { questionText } from "../src/sources/chat.ts";

// The worker loads background.ts, which moves old settings out of the temp folder as it loads: a folder of its own.
process.env.TEMP = process.env.TMP = process.env.TMPDIR = process.env.ORCA_USER_DATA_PATH = mkdtempSync(join(tmpdir(), "speak-to-me-chat-"));

test("questionText reads one or several questions", () => {
  assert.equal(questionText({ body: { question: "  Which one?  " } }), "Which one?");
  assert.equal(questionText({ body: { questions: [{ question: "First?" }, { question: "Second?" }] } }), "First?\nSecond?");
  assert.equal(questionText(undefined), "");
});

test("questionText comes back empty on malformed payloads instead of throwing", () => {
  assert.equal(questionText({ body: { questions: "oops" as never } }), "");
  assert.equal(questionText({ body: { question: 42 as never } }), "");
  assert.equal(questionText({ body: { questions: [null] as never } }), "");
  assert.equal(questionText({ body: { questions: [{}] } }), "");
  assert.equal(questionText({}), "");
});

test("a question already answered or cancelled is not among the reply's questions", async () => {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { DatabaseSync } = (await import("node:sqlite" as string)) as typeof import("node:sqlite");
  const dir = mkdtempSync(join(tmpdir(), "speak-to-me-chat-"));
  const db = new DatabaseSync(join(dir, "agent-session-domain.db"));
  db.exec(`CREATE TABLE journal_items (session_id TEXT, epoch TEXT, item_id TEXT, kind TEXT, message_role TEXT, assistant_prose INTEGER,
    lifecycle_state TEXT, payload_json TEXT, hidden INTEGER, root INTEGER, sequence INTEGER, sequence_index INTEGER, ordinal INTEGER)`);
  const add = db.prepare("INSERT INTO journal_items VALUES ('S', 'e', ?, ?, ?, ?, ?, ?, 0, 1, ?, 0, 0)");
  let n = 0;
  const row = (kind: string, role: string | null, prose: number, state: string | null, payload: object) => add.run(`i${++n}`, kind, role, prose, state, JSON.stringify(payload), n);
  row("message", "user", 0, null, { observedAt: 1_000, body: { blocks: [{ type: "text", text: "Go" }] } });
  row("question", null, 0, null, { body: { question: "Answered by a choice?", state: "resolved" } });
  row("question", null, 0, "cancelled", { body: { question: "Cancelled?" } });
  row("question", null, 0, null, { body: { question: "Still open?" } });
  row("message", "assistant", 1, null, { body: { blocks: [{ type: "text", text: "Here it is." }] } });
  row("turn", null, 0, null, { body: { state: "completed" } });
  db.close();
  const before = process.env.ORCA_USER_DATA_PATH;
  process.env.ORCA_USER_DATA_PATH = dir;
  try {
    const { replies } = await import("../src/sources/chat.ts");
    const [only] = await replies("S", "e");
    assert.deepEqual(only.interrupts, ["Still open?"]);
    // Each question keeps its own item id, so the same words asked twice are still two questions.
    assert.deepEqual(only.interruptIds, ["i4"]);
  } finally {
    if (before === undefined) delete process.env.ORCA_USER_DATA_PATH;
    else process.env.ORCA_USER_DATA_PATH = before;
  }
});

const look = "Look around: find what is waiting on your owner and suggest up to 5 next steps for their Suggestions list.\n\nOrca started this background run. This run only reads.";
const tidy = "Tidy-up: tidy your memory using your chats since your last tidy-up. Orca started this background run.";

type Sent = { text: string; from?: object; typedBy?: object; origin?: string; automationRun?: object; question?: string; answer?: string };

/**
 * A data folder as Orca keeps it, removed after the test: each chat's messages with an answer each,
 * the chats most recently active first in the order given, and the tab on screen when `focus` says so.
 */
async function orcaData(t: TestContext, chats: { id: string; folder?: string; title?: string; sent: Sent[] }[], focus?: { folder: string; tab?: string }) {
  const { mkdirSync, mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { DatabaseSync } = (await import("node:sqlite" as string)) as typeof import("node:sqlite");
  const dir = mkdtempSync(join(tmpdir(), "speak-to-me-chat-"));
  const before = process.env.ORCA_USER_DATA_PATH;
  t.after(() => {
    if (before === undefined) delete process.env.ORCA_USER_DATA_PATH;
    else process.env.ORCA_USER_DATA_PATH = before;
    rmSync(dir, { recursive: true, force: true });
  });
  process.env.ORCA_USER_DATA_PATH = dir;
  const db = new DatabaseSync(join(dir, "agent-session-domain.db"));
  try {
    db.exec(`CREATE TABLE agent_session_records (session_id TEXT, record_json TEXT);
      CREATE TABLE journal_chat_state (session_id TEXT, epoch TEXT, last_sequence INTEGER, last_activity_at INTEGER);
      CREATE TABLE journal_items (session_id TEXT, epoch TEXT, item_id TEXT, kind TEXT, message_role TEXT, assistant_prose INTEGER,
      lifecycle_state TEXT, payload_json TEXT, hidden INTEGER, root INTEGER, sequence INTEGER, sequence_index INTEGER, ordinal INTEGER, prompt INTEGER)`);
    const add = db.prepare("INSERT INTO journal_items VALUES (?, 'e', ?, ?, ?, ?, NULL, ?, 0, 1, ?, 0, 0, ?)");
    let n = 0;
    for (const [i, chat] of chats.entries()) {
      db.prepare("INSERT INTO agent_session_records VALUES (?, ?)").run(chat.id, JSON.stringify({ conversationName: chat.title, location: { workspaceId: `repo::${chat.folder ?? "/elsewhere"}` } }));
      db.prepare("INSERT INTO journal_chat_state VALUES (?, 'e', 1, ?)").run(chat.id, 1_000_000 - i);
      const row = (kind: string, role: string | null, prose: number, payload: object, prompt = 0) => add.run(chat.id, `i${++n}`, kind, role, prose, JSON.stringify(payload), n, prompt);
      for (const { text, from, typedBy, origin, automationRun, question, answer = "Here it is." } of chat.sent) {
        row("message", "user", 0, { observedAt: 2_000 + n, body: { blocks: [{ type: "text", text }], from, typedBy, origin, automationRun } }, 1);
        row("message", "assistant", 1, { body: { blocks: [{ type: "text", text: answer }] } });
        if (question) row("question", null, 0, { body: { question } });
        row("turn", null, 0, { body: { state: "completed" } });
      }
    }
  } finally {
    db.close();
  }
  if (focus) {
    mkdirSync(join(dir, "profiles", "local-default"), { recursive: true });
    const profile = new DatabaseSync(join(dir, "profiles", "local-default", "profile-state.db"));
    try {
      profile.exec("CREATE TABLE profile_state_document_parts (domain TEXT, part_key TEXT, payload TEXT)");
      const put = profile.prepare("INSERT INTO profile_state_document_parts VALUES ('workspaceSession', ?, ?)");
      const workspace = `repo::${focus.folder}`;
      put.run(JSON.stringify(["activeWorktreeId"]), JSON.stringify(workspace));
      put.run(JSON.stringify(["activeTabIdByWorktree", workspace]), JSON.stringify(focus.tab ? `structured-agent-session-${focus.tab}` : null));
    } finally {
      profile.close();
    }
  }
}

test("only a run Orca started itself is marked as one, not a person's or a bot's message", async (t) => {
  const cases: [name: string, sent: Sent, background: boolean][] = [
    ["a tidy-up of an older Orca", { text: "Tidy-up: tidy your memory using your chats since your last tidy-up. You have no tools in this run." }, true],
    ["a tidy-up", { text: tidy }, true],
    ["a look around", { text: look }, true],
    ["a look around of an older Orca", { text: look.replace("Orca started this background run. ", "") }, true],
    ["a person quoting the sentence", { text: 'Why does it say "Orca started this background run"?' }, false],
    ["a person quoting a whole run", { text: `What is this?\n${look}` }, false],
    ["a person's run prompt after a space", { text: ` ${tidy}` }, false],
    ["a person pasting a whole run", { text: `${tidy}\nWhat is this?`, typedBy: { by: "host" } }, false],
    ["the person's next message in a run's chat", { text: "Which lines did you move?" }, false],
    ["a person's own tidy-up", { text: "Tidy-up: 책상 정리해 줘" }, false],
    ["a bot's message", { text: "Here is the report.", from: { id: "bot:helper" } }, false],
  ];
  await orcaData(t, [{ id: "S", sent: cases.map(([, sent]) => sent) }]);
  const { replies } = await import("../src/sources/chat.ts");
  const all = await replies("S", "e");
  assert.equal(all.length, cases.length);
  for (const [i, [name, sent, background]] of cases.entries()) {
    assert.equal(all[i].background === true, background, name);
    assert.equal(all[i].fromAgent, sent.from !== undefined, name);
  }
});

/** The reading table: what each kind of message looks like in Orca's journal, and whether its answer is read by itself. */
const mail = (from: string, type: string, rest: string, ownerSourced?: true): Sent => ({
  text: `──── From: ${from.toUpperCase()} (${from}) (${type}) ────\n${rest}`,
  from: { kind: "agent", orchestration: { message: "mail-notice", messages: [{ messageId: "msg_1", from, ownerSourced }] } },
});
const room = (rest: string, history = "[]"): Sent => ({
  text: `You are responding in the shared group "Trip" as "Mina". Room history below is what was said since your last reply here.\n\n<quoted_room_history>\n${history}\n</quoted_room_history>\n\n${rest}`,
});
const original = "Original human instruction (room message 1f0c):\nWhere do we eat?";
const said = JSON.stringify([{ author: { kind: "bot", id: "b", name: "Jun" }, text: "I would book the noodle place." }]);
const automation = (trigger: string, wait?: object): Sent => ({ text: "Check the build.", origin: "automation-run", automationRun: { runId: "r", trigger, wait } });
const report = mail("structworker_1", "worker_done", "Subject: Done");

const READ = ["Here it is."];
const table: [row: string, sent: Sent, heard: string[], title?: string][] = [
  ["1: a question after a bot's mail", { ...report, question: "Shall I go on?" }, ["Shall I go on?"]],
  ["2: what the person wrote on an item", mail("orca:items", "status", 'Subject: Your owner commented (item 7 "Trip")\nGo ahead.', true), READ],
  ["2: the same in an older Orca, which marks it only in words", mail("orca:items", "status", 'Subject: Your owner updated (item 7 "Trip")\nGo ahead.'), READ],
  ["2: several mails at once, one about what the person did", { ...mail("orca:items", "status", "", true), text: "[Orca: 2 messages, oldest first; a later message from the same sender may supersede an earlier one.]" }, READ],
  ["2: any other item mail", mail("orca:items", "status", 'Subject: Orca checked back (item 7 "Trip")'), []],
  ["3: the person writing in a Look around chat", { text: "The second one first.", typedBy: { by: "host" } }, READ, "Look around"],
  ["3: the look around itself", { text: look }, [], "Look around"],
  ["3: a memory tidy-up, Orca's other run", { text: tidy }, []],
  ["4: the person through Telegram", { text: "Are we done?", origin: "connector" }, []],
  ["5: a group turn another member asked for", room(`Jun mentioned you with @Mina in its reply, asking you to take a turn.\n\n${original}`, said), []],
  ["6: an automation on a schedule", automation("scheduled"), []],
  ["6: its question", { ...automation("scheduled"), question: "Shall I go on?" }, ["Shall I go on?"]],
  ["7: an automation a webhook or GitHub started", automation("event"), []],
  ["8: a worker's report", report, []],
  ["9: a one-time reminder", automation("scheduled", { kind: "time" }), READ],
  ["9: a check that waited for an event", automation("event", { kind: "event" }), READ],
  ["9: an automation the person ran by hand", automation("manual"), READ],
  ["10: a group turn for the person's words", room(original), READ],
  ["10: the same after another member answered them first", room(original, said), READ],
  ["11: the person on another device", { text: "On my way.", typedBy: { by: "device" } }, READ],
  ["11: the person pasting a group turn", { ...room("Jun mentioned you with @Mina in its reply."), typedBy: { by: "device" } }, READ],
  ["12: a message without any mark", { text: "Run this and tell me." }, READ],
];

/** The reader on Orca's own files, from before the chat's message on: `run` lets seconds pass, `spoken` is what was made into speech. */
async function listening(id: string, during: (at: { run: (seconds: number) => Promise<void>; spoken: string[] }) => Promise<void>) {
  const chat = await import("../src/sources/chat.ts");
  const background = await import("../src/background.ts");
  const spoken: string[] = [];
  mock.timers.enable({ apis: ["setInterval", "Date"], now: 1 });
  try {
    background.start({
      chats: () => chat.conversations(),
      revisions: () => chat.revisions(),
      chatReplies: (session, epoch, look) => chat.replies(session, epoch, 30, look),
      lastAsked: (session) => chat.lastAsked(session),
      pulse: async () => ({ conversationId: `chat:${id}`, fingerprint: "" }),
      replies: async () => [],
      speak: () => new Promise(() => {}),
      synth: (text) => (spoken.push(text), new Promise(() => {})),
      log: () => {},
    });
    background.panelPulse(false, { autoRead: true, wanted: "current", include: "answer", notes: true, rules: {}, voice: "en-US-AvaNeural", rate: "+0%", pitch: "+0Hz", volume: "+0%" } as never);
    await during({
      run: async (seconds) => {
        for (let s = 0; s < seconds; s++) {
          mock.timers.tick(1_000);
          for (let k = 0; k < 50; k++) await new Promise((resolve) => setImmediate(resolve));
        }
      },
      spoken,
    });
  } finally {
    background.stop();
    mock.timers.reset();
  }
}

for (const [i, [row, sent, heard, title]] of table.entries())
  test(`reading table ${row}`, async (t) => {
    await orcaData(t, [{ id: `T${i}`, title, sent: [sent] }]);
    await listening(`T${i}`, async ({ run, spoken }) => {
      await run(15);
      assert.deepEqual(spoken, heard);
    });
  });

/** Writes on in a chat of `orcaData` while the reader runs: a message (`turn`: the running turn it joins), the agent's work and the turn's start and end. */
async function writing(id: string, during: (at: { ask: (sent: Sent, turn?: string) => void; work: () => void; begin: () => string; finish: (turn: string, answer: string) => void }) => Promise<void>) {
  const { DatabaseSync } = (await import("node:sqlite" as string)) as typeof import("node:sqlite");
  const db = new DatabaseSync(join(process.env.ORCA_USER_DATA_PATH!, "agent-session-domain.db"));
  let n = 100;
  const row = (kind: string, role: string | null, payload: object) => {
    db.prepare("INSERT INTO journal_items VALUES (?, 'e', ?, ?, ?, ?, NULL, ?, 0, 1, ?, 0, ?, ?)").run(id, `w${++n}`, kind, role, Number(role === "assistant"), JSON.stringify(payload), n, n, Number(role === "user"));
    db.prepare("UPDATE journal_chat_state SET last_sequence = ? WHERE session_id = ?").run(n, id);
    return `w${n}`;
  };
  try {
    await during({
      ask: ({ text, ...body }, turn) => void row("message", "user", { observedAt: Date.now(), turnScope: turn ? { kind: "turn", turnItemId: turn } : { kind: "thread" }, body: { blocks: [{ type: "text", text }], ...body } }),
      work: () => void row("tool-call", null, {}),
      begin: () => row("turn", null, { body: { state: "running" } }),
      finish: (turn, answer) => {
        row("message", "assistant", { body: { blocks: [{ type: "text", text: answer }] } });
        db.prepare("UPDATE journal_items SET payload_json = ? WHERE item_id = ?").run(JSON.stringify({ body: { state: "completed" } }), turn);
      },
    });
  } finally {
    db.close();
  }
}

const called = room(`Jun mentioned you with @Mina in its reply, asking you to take a turn.\n\n${original}`, said);
const quietLater = [1, 2, 3, 4, 5, 6, 7, 8].flatMap((seconds) => [["another member's call", called, seconds], ["a Telegram message", { text: "And from here?", origin: "connector" }, seconds]] as [string, Sent, number][]);
for (const [by, sent, seconds] of quietLater)
  test(`the answer to the person is read to its end with ${by} ${seconds} s after it`, async (t) => {
    const id = `${by}${seconds}`;
    await orcaData(t, [{ id, sent: [{ text: "Hi", answer: "" }] }]);
    const { readingNow } = await import("../src/background.ts");
    await listening(id, ({ run, spoken }) =>
      writing(id, async ({ ask, begin, finish }) => {
        await run(6);
        ask(room(original));
        finish(begin(), "The noodle place.");
        await run(seconds);
        ask(sent);
        const turn = begin();
        await run(4);
        finish(turn, "I agree with Jun.");
        await run(12);
        assert.deepEqual(spoken, ["The noodle place."]);
        // The voice never ends here: only a message of the person's would have stopped it.
        assert.equal(readingNow(), true);
        ask(room("Original human instruction (room message 2a):\nAnd then?\n\nJun mentioned you with @Mina."));
        await run(2);
        assert.equal(readingNow(), false);
      }),
    );
  });

test("a member's call is not the person writing; the person's own words are, also about such a call", async (t) => {
  const told = JSON.stringify([{ author: { kind: "bot", id: "b", name: "Jun" }, text: "Mina mentioned you with @Jun." }]);
  await orcaData(t, [
    { id: "ASK1", sent: [called] },
    { id: "ASK2", sent: [room(original, told)] },
    { id: "ASK3", sent: [{ ...called, typedBy: { by: "host" } }] },
  ]);
  const { conversations, lastAsked } = await import("../src/sources/chat.ts");
  assert.deepEqual((await conversations()).map((c) => c.askedAt > 0), [false, true, true]);
  assert.deepEqual(await Promise.all(["ASK1", "ASK2", "ASK3"].map(async (id) => (await lastAsked(id)) > 0)), [false, true, true]);
});

const typed: Sent = { text: "How many are left?", typedBy: { by: "host" } };
const joining: [name: string, first: Sent, then: Sent[], heard: string[]][] = [
  ["the person's, which an automation joins", typed, [automation("scheduled")], ["Three are left."]],
  ["the person's, which two automations join", typed, [automation("scheduled"), automation("scheduled")], ["Three are left."]],
  ["the person's, which a bot's mail joins", typed, [report], []],
  ["a bot's, which an automation joins", report, [automation("scheduled")], []],
];
for (const [i, [name, first, then, heard]] of joining.entries())
  test(`the answer of a turn is ${heard.length ? "read" : "not read"}: ${name}`, async (t) => {
    const id = `JOIN${i}`;
    await orcaData(t, [{ id, sent: [{ text: "Hi", answer: "" }] }]);
    await listening(id, ({ run, spoken }) =>
      writing(id, async ({ ask, work, begin, finish }) => {
        await run(6);
        ask(first);
        const turn = begin();
        work();
        await run(2);
        for (const sent of then) ask(sent, turn), work(), await run(2);
        finish(turn, "Three are left.");
        await run(12);
        assert.deepEqual(spoken, heard);
      }),
    );
  });

test("an automation with a turn of its own after the person's is not read", async (t) => {
  await orcaData(t, [{ id: "OWN", sent: [typed, automation("scheduled")].map((sent, i) => ({ ...sent, answer: `Answer ${i + 1}.` })) }]);
  const { replies } = await import("../src/sources/chat.ts");
  assert.deepEqual((await replies("OWN", "e")).map((r) => r.quiet === true), [false, true]);
});

test("the shortcut does not guess a chat only Orca's own runs wrote in", async (t) => {
  const run = { id: "R", folder: "/bot", sent: [{ text: tidy }] };
  const person = { id: "P", folder: "/project", sent: [{ text: "Go" }] };
  // The run's chat was active last.
  await orcaData(t, [run, person], { folder: "/bot" });
  const { conversations, lastAsked } = await import("../src/sources/chat.ts");
  const { current, publicShape } = await import("../src/worker.ts");
  const listed = await conversations();
  assert.deepEqual(listed.map((c) => [c.id, c.askedAt > 0, c.background === true]), [["chat:R", false, true], ["chat:P", true, false]]);
  assert.equal(await lastAsked("R"), 0);
  // The focused folder holds only the run's chat: it is passed over for the person's, elsewhere.
  assert.deepEqual(await current(listed.map(publicShape)), { id: "chat:P", how: "latest" });
});

test("in one folder the person's chat is guessed, not the run's beside it", async (t) => {
  await orcaData(t, [{ id: "R", folder: "/bot", sent: [{ text: look }] }, { id: "P", folder: "/bot", sent: [{ text: "Go" }] }], { folder: "/bot" });
  const { conversations } = await import("../src/sources/chat.ts");
  const { current, publicShape } = await import("../src/worker.ts");
  assert.deepEqual(await current((await conversations()).map(publicShape)), { id: "chat:P", how: "folder" });
});

test("a run's chat on screen, or the only chat there is, is still the one", async (t) => {
  await orcaData(t, [{ id: "R", folder: "/bot", sent: [{ text: tidy }] }, { id: "P", sent: [{ text: "Go" }] }], { folder: "/bot", tab: "R" });
  const { conversations } = await import("../src/sources/chat.ts");
  const { current, publicShape } = await import("../src/worker.ts");
  const listed = await conversations();
  assert.deepEqual(await current(listed.map(publicShape)), { id: "chat:R", how: "tab" });
  const { rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  rmSync(join(process.env.ORCA_USER_DATA_PATH!, "profiles"), { recursive: true });
  assert.deepEqual(await current(listed.filter((c) => c.id === "chat:R").map(publicShape)), { id: "chat:R", how: "latest" });
});

test("a person who writes on in a run's chat has asked there, as has one who pasted a run", async (t) => {
  await orcaData(t, [
    { id: "R", sent: [{ text: tidy }, { text: "Which lines did you move?" }] },
    { id: "P", sent: [{ text: tidy, typedBy: { by: "host" } }] },
  ]);
  const { conversations, lastAsked } = await import("../src/sources/chat.ts");
  const listed = await conversations();
  assert.deepEqual(listed.map((c) => [c.askedAt > 0, c.background === true]), [[true, false], [true, false]]);
  assert.ok((await lastAsked("R")) > 0);
  assert.ok((await lastAsked("P")) > 0);
});

test("without a folder from Orca, a Mac's data folder is the one in Application Support", async () => {
  const { orcaDir } = await import("../src/sources/chat.ts");
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  const { ORCA_USER_DATA_PATH, ORCA_USER_DATA } = process.env;
  delete process.env.ORCA_USER_DATA_PATH;
  delete process.env.ORCA_USER_DATA;
  try {
    Object.defineProperty(process, "platform", { ...platform, value: "darwin" });
    assert.equal(orcaDir(), join(homedir(), "Library", "Application Support", "orca"));
    Object.defineProperty(process, "platform", { ...platform, value: "linux" });
    assert.equal(orcaDir(), join(homedir(), ".config", "orca"));
  } finally {
    Object.defineProperty(process, "platform", platform);
    if (ORCA_USER_DATA_PATH !== undefined) process.env.ORCA_USER_DATA_PATH = ORCA_USER_DATA_PATH;
    if (ORCA_USER_DATA !== undefined) process.env.ORCA_USER_DATA = ORCA_USER_DATA;
  }
});

// The reader stops when the person has written since it began: `lastAsked` is what it goes by.
test("a message arriving while a reply is read stops it only when the person sent it from Orca", async (t) => {
  const cases: [name: string, sent: Sent, stops: boolean][] = [
    ["an automation", { text: "Check the board", origin: "automation-run" }, false],
    ["carrying on after a restart", { text: "Continue where you left off", origin: "restart-continuation" }, false],
    ["another bot's mail", { text: "Here is the report.", from: { id: "bot:helper" } }, false],
    ["the person at the computer", { text: "Stop, do this", typedBy: { by: "host" } }, true],
    ["the person on the phone", { text: "Stop, do this", typedBy: { by: "device" } }, true],
    ["the person on Telegram, whose answer is not read", { text: "Stop, do this", origin: "connector" }, false],
    ["a message with no mark at all, as in a group room", { text: "Stop, do this" }, true],
  ];
  await orcaData(t, cases.map(([name, sent]) => ({ id: name, sent: [{ text: "Go", typedBy: { by: "host" } }, sent] })));
  const { lastAsked, replies } = await import("../src/sources/chat.ts");
  for (const [name, , stops] of cases) {
    const began = (await replies(name, "e"))[0]!.at;
    assert.equal((await lastAsked(name)) > began, stops, name);
  }
});

test("an automation does not count as the person writing, and marks no chat as a run of Orca's own", async (t) => {
  const automation = { text: "Check the board", origin: "automation-run" };
  await orcaData(t, [{ id: "A", folder: "/bot", sent: [automation] }, { id: "R", folder: "/bot", sent: [{ text: tidy }, automation] }, { id: "P", folder: "/bot", sent: [{ text: "Go" }, automation] }], { folder: "/bot" });
  const { conversations } = await import("../src/sources/chat.ts");
  const { current, publicShape } = await import("../src/worker.ts");
  const listed = await conversations();
  assert.deepEqual(listed.map((c) => [c.id, c.askedAt > 0, c.background === true]), [["chat:A", false, false], ["chat:R", false, false], ["chat:P", true, false]]);
  // The chat the person wrote in is guessed, not the one an automation wrote in last.
  assert.deepEqual(await current(listed.map(publicShape)), { id: "chat:P", how: "folder" });
});
