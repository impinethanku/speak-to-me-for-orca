import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import type { Reply } from "../src/replies.ts";
import { conversationForSession, conversations, lastPrompt, latestReplies, remoteChats, remoteId, remoteParts, toReplies, type Exec, type RemoteAgent, type RemoteConversation, type RemoteRead } from "../src/sources/remote.ts";

// The background reader keeps its settings in the temp folder; point it at an empty one before loading it.
process.env.TEMP = process.env.TMP = process.env.TMPDIR = mkdtempSync(join(tmpdir(), "speak-to-me-test-"));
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

test("the same question answered the same way again is another reply, and keeps its id when the first slides out", () => {
  const twice = { ...chat, id: "remote:Orca-Server:twice" };
  const [first] = toReplies(twice, read(turn("Run the tests.", "All pass.")));
  const both = toReplies(twice, read([...turn("Run the tests.", "All pass."), ...turn("Run the tests.", "All pass.")]));
  assert.equal(both[0].id, first.id);
  assert.notEqual(both[1].id, first.id);
  assert.deepEqual(latestReplies(twice, read([...turn("Run the tests.", "All pass."), ...turn("Run the tests.", "All pass.")])).map((r) => r.id), [both[1].id]);
  // The read holds only the newest entries: with the first one gone, the second is still the second, not a reply already read.
  assert.equal(toReplies(twice, read(turn("Run the tests.", "All pass.")))[0].id, both[1].id);
  // Another chat counts its own.
  assert.equal(toReplies({ ...chat, id: "remote:Orca-Server:other" }, read(turn("Run the tests.", "All pass.")))[0].id.split(":").length, 4);
});

test("the last message the person wrote is told from the one before, also in the same words", () => {
  const c = { ...chat, id: "remote:Orca-Server:asked" };
  const one = lastPrompt(c, read(turn("Again.", "Done.")));
  assert.equal(lastPrompt(c, read(turn("Again.", "Done and more."))), one); // the agent wrote, not the person
  const two = lastPrompt(c, read([...turn("Again.", "Done."), ask("Again.")]));
  assert.notEqual(two, one);
  // The first one slides out of the read: nobody wrote, so nothing changes.
  assert.equal(lastPrompt(c, read([say("Done."), ask("Again."), say("Done.")])), two);
  assert.notEqual(lastPrompt(c, read([ask("Again."), say("Done."), ask("Something else.")])), two);
  assert.equal(lastPrompt(c, read([say("Only the agent.")])), "");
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
    server.listed.A = [remoteAgent("made-later"), remoteAgent("old-1"), remoteAgent("old-2")];
    assert.deepEqual(await listing(), ["made-later new", "old-1", "old-2"]);
    assert.deepEqual(await listing(), ["made-later new", "old-1", "old-2"]);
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

/** The background reader over remote chats, wired as the worker wires it, with one local chat beside them. */
async function reader(server: ReturnType<typeof servers>, now: number, during: (io: { run: (seconds: number) => Promise<void>; spoken: string[]; local: { replies: Reply[]; rev: string }; logs: string[] }) => Promise<void>) {
  mock.timers.enable({ apis: ["setInterval", "Date"], now });
  const run = async (seconds: number) => {
    for (let i = 0; i < seconds; i++) {
      mock.timers.tick(1_000);
      for (let k = 0; k < 50; k++) await new Promise((resolve) => setImmediate(resolve));
    }
  };
  const remotes = remoteChats(() => ["A"], server.exec);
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
    server.listed.A = [{ ...remoteAgent("made-now"), title: "New chat" }, remoteAgent("before")];
    server.reads["made-now"] = read(turn("Version?", "It is version two."));
    await run(20);
    assert.deepEqual(spoken, ["From New chat. It is version two."]);
    background.stopReading();
    // The old chat is read from its next answer on.
    server.listed.A = [{ ...remoteAgent("made-now"), title: "New chat" }, remoteAgent("before", 2)];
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
