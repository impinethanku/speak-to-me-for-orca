import assert from "node:assert/strict";
import { test } from "node:test";
import { conversationForSession, conversations, latestReplies, remoteId, remoteParts, toReplies, type RemoteAgent, type RemoteConversation, type RemoteRead } from "../src/sources/remote.ts";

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
