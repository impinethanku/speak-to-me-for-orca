/**
 * Replies from Orca's chat view, for every agent it runs there (Claude, Codex, Antigravity, …).
 *
 * Orca keeps each chat as a journal of items in `agent-session-domain.db`: the person's messages,
 * the agent's text blocks, tool calls and a `turn` item per turn. The plugin API gives no access to
 * the conversation, so this reads that file directly, read-only. It is Orca's private format and
 * can change in any release; everything here fails soft and the panel says so.
 */

import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { query, together, type Row } from "../sqlite.ts";
import { BACKGROUND_RUN_OPENINGS, CALLED_BY_MEMBER, OWNER_ITEM, isBackgroundRun, isSilent, oneLine, pathOf, placeOf, summarize, type Conversation, type Reply, type Step } from "../replies.ts";

/** Orca's data folder. On Windows it is %APPDATA%\\orca and on a Mac ~/Library/Application Support/orca, not ~/.config/orca. */
export const orcaDir = () =>
  process.env.ORCA_USER_DATA_PATH ?? // the profile this Orca runs from
  process.env.ORCA_USER_DATA ??
  (process.platform === "win32"
    ? join(process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"), "orca")
    : process.platform === "darwin"
      ? join(homedir(), "Library", "Application Support", "orca")
      : join(homedir(), ".config", "orca"));
export const chatDb = () => join(orcaDir(), "agent-session-domain.db");

export const available = () => existsSync(chatDb());

type Record = {
  provider?: string;
  conversationName?: string;
  location?: { workspaceId?: string };
  lastTurn?: { prompt?: string };
  providerHandleChain?: { handle?: { sessionId?: string; threadId?: string; nativeId?: string } }[];
};

const parse = <T>(json: unknown): T | undefined => {
  try {
    return JSON.parse(String(json)) as T;
  } catch {
    return undefined;
  }
};

export type ChatConversation = Conversation & { epoch: string; nativeIds: string[]; home?: string };

/** `isBackgroundRun` for a user message's row, so SQL can leave the runs out of "when did the person last write". */
const runPrompt = (row: string) => {
  const first = `(SELECT json_extract(b.value, '$.text') FROM json_each(${row}.payload_json, '$.body.blocks') b
      WHERE json_extract(b.value, '$.type') = 'text' AND json_extract(b.value, '$.text') <> '' ORDER BY b.key LIMIT 1)`;
  const opens = BACKGROUND_RUN_OPENINGS.map((o) => `substr(${first}, 1, ${o.length}) = '${o.replaceAll("'", "''")}'`);
  return `(json_extract(${row}.payload_json, '$.body.typedBy') IS NULL AND COALESCE(${opens.join(" OR ")}, 0))`;
};

/** `CALLED_BY_MEMBER` for a row's JSON, where a line ends in the two characters \n. The words after it tell the call from the person's own text. */
const CALLED_ROW = String.raw`%</quoted_room_history>\n\n% mentioned you with @%\n\n% (room message %`;

/**
 * A user message's row that someone other than Orca or another agent sent. Orca marks in `origin` what it sends by
 * itself: an automation, or carrying on after a restart. A bot calling another in a group chat has no mark. `connector` (Telegram and the like) is the person.
 */
const fromOutside = (row: string) => `json_extract(${row}.payload_json, '$.body.from') IS NULL AND NOT ${runPrompt(row)}`;
const byPerson = (row: string) =>
  `${fromOutside(row)} AND COALESCE(json_extract(${row}.payload_json, '$.body.origin'), '') NOT IN ('automation-run', 'restart-continuation')
    AND NOT (json_extract(${row}.payload_json, '$.body.typedBy') IS NULL AND ${row}.payload_json LIKE '${CALLED_ROW}')`;

/** What a chat's journal says about it, kept until its revision (`epoch:last_sequence`) changes. */
const facts = new Map<string, Row>();
const revOf = (chat: Row) => `${chatDb()}:${chat.epoch}:${chat.last_sequence}`;

/** How many of the newest messages are asked for the latest time: a row with an earlier time can stand above a later one. */
const NEWEST = 12;

/** A column of the newest prompts in one chat's journal that pass `where`; reading stops at them, a long chat's prompts being megabytes. */
const newestPrompt = (column: string, session: string, epoch: string, where: string, count = 1) =>
  `(SELECT ${column} FROM journal_items u WHERE u.session_id = ${session} AND u.epoch = ${epoch} AND u.hidden = 0 AND u.prompt = 1 AND ${where}
      ORDER BY u.sequence DESC, u.sequence_index DESC LIMIT ${count})`;

/** For a read through an index an older Orca does not have; any other failure, a lock included, stays one. */
const unindexed = (error: unknown) => {
  if (!/no such index/.test(String((error as Error).message))) throw error;
};

/** Looks into the journals of these chats only; reading every chat's prompts each time costs tens of MB. */
async function readFacts(db: string, chats: Row[]) {
  const rows = await query(
    db,
    `WITH c AS MATERIALIZED (
       SELECT json_extract(value, '$[0]') AS id, json_extract(value, '$[1]') AS epoch FROM json_each(?)),
     h AS MATERIALIZED (
       SELECT id, epoch, EXISTS (SELECT 1 FROM journal_items i WHERE i.session_id = c.id AND i.epoch = c.epoch AND i.hidden = 0
         AND i.message_role = 'assistant' AND i.assistant_prose = 1) AS prose FROM c),
     t AS MATERIALIZED (
       SELECT id, epoch, prose, prose AND ${newestPrompt("1", "h.id", "h.epoch", fromOutside("u"))} AS told FROM h)
     SELECT id, prose, told,
            CASE WHEN prose THEN (SELECT MAX(json_extract(a.payload_json, '$.observedAt')) FROM journal_items a WHERE a.rowid IN ${newestPrompt("u.rowid", "t.id", "t.epoch", byPerson("u"), NEWEST)}) END AS asked_at,
            CASE WHEN prose AND told IS NOT 1 THEN ${newestPrompt("1", "t.id", "t.epoch", runPrompt("u"))} END AS ran
       FROM t`,
    [JSON.stringify(chats.map((chat) => [chat.session_id, chat.epoch]))],
  );
  const revs = new Map(chats.map((chat) => [String(chat.session_id), revOf(chat)]));
  for (const row of rows) facts.set(String(row.id), { ...row, rev: revs.get(String(row.id)) });
}

const unwritten = new Map<string, { at: string; value: unknown }>();

/** What `read` gave last time while Orca's database files stay as they were: nothing is read when every chat rests. */
async function whileUnwritten<T>(key: string, read: () => Promise<T>): Promise<T> {
  const db = chatDb();
  const files = [db, `${db}-wal`].map((file) => statSync(file, { bigint: true, throwIfNoEntry: false }));
  const at = `${db}|${files.map((f) => f && `${f.size}:${f.mtimeNs}`)}`;
  // Windows' clock moves in steps, so a write right after another can leave the same time: trust only older ones.
  const settled = files.every((f) => !f || Date.now() - Number(f.mtimeMs) > 1000);
  const had = unwritten.get(key);
  if (had?.at === at) return had.value as T;
  const value = await read();
  if (settled) unwritten.set(key, { at, value });
  else unwritten.delete(key);
  return value;
}

/** Chats that have at least one reply, most recently active first. */
export const conversations = async (limit = 40): Promise<ChatConversation[]> => [
  ...(await whileUnwritten(`list:${limit}`, () => together(chatDb(), () => listChats(limit)))),
];

async function listChats(limit: number): Promise<ChatConversation[]> {
  const db = chatDb();
  const states = await query(
    db,
    `SELECT s.session_id, s.epoch, s.last_sequence, s.last_activity_at FROM journal_chat_state s
      WHERE s.epoch IS NOT NULL AND EXISTS (SELECT 1 FROM agent_session_records r WHERE r.session_id = s.session_id)
      ORDER BY s.last_activity_at DESC`,
  );
  const picked: Row[] = [];
  for (let i = 0; i < states.length && picked.length < limit; i += limit) {
    const some = states.slice(i, i + limit);
    const stale = some.filter((s) => facts.get(String(s.session_id))?.rev !== revOf(s));
    if (stale.length) await readFacts(db, stale);
    picked.push(...some.filter((s) => facts.get(String(s.session_id))?.prose));
  }
  picked.splice(limit);
  // Titles change without the journal moving, so the records of the listed chats are read every time.
  const records = new Map(
    (await query(db, `SELECT session_id, record_json FROM agent_session_records WHERE session_id IN (SELECT value FROM json_each(?))`, [
      JSON.stringify(picked.map((s) => s.session_id)),
    ])).map((r) => [String(r.session_id), r.record_json]),
  );
  const rows: Row[] = picked.map((s) => ({ ...s, ...facts.get(String(s.session_id)), record_json: records.get(String(s.session_id)) }));
  return rows.map((row) => {
    const record = parse<Record>(row.record_json) ?? {};
    const nativeIds = (record.providerHandleChain ?? [])
      .map((link) => link.handle?.sessionId ?? link.handle?.threadId ?? link.handle?.nativeId)
      .filter((id): id is string => typeof id === "string");
    return {
      id: `chat:${row.session_id}`,
      source: "chat" as const,
      agent: record.provider ?? "agent",
      title: record.conversationName || oneLine(record.lastTurn?.prompt ?? "", 80) || "Chat",
      place: placeOf(record.location?.workspaceId),
      path: pathOf(record.location?.workspaceId),
      updatedAt: Number(row.last_activity_at) || 0,
      askedAt: Number(row.asked_at) || 0,
      // An automation's message still counts here: a chat it writes in is no more a run of Orca's own than before.
      ...(Number(row.ran) && !Number(row.told) ? { background: true } : {}),
      epoch: String(row.epoch),
      nativeIds,
      home: typeof (record as { launchDirectory?: unknown }).launchDirectory === "string" ? (record as { launchDirectory: string }).launchDirectory : undefined,
    };
  });
}

type Payload = {
  body?: {
    kind?: string;
    role?: string;
    state?: string;
    blocks?: { type?: string; text?: string }[];
    from?: { orchestration?: { messages?: { ownerSourced?: boolean }[] } };
    typedBy?: unknown;
    origin?: string;
    automationRun?: { trigger?: string; wait?: unknown };
    question?: string;
    questions?: { question?: string }[];
  };
  turnScope?: { turnItemId?: string };
  observedAt?: number;
};

/** What a `question` item asks, as one line per question; empty for malformed payloads. */
export function questionText(payload: Payload | undefined): string {
  const list = payload?.body?.questions;
  const questions = (Array.isArray(list) ? list : [])
    .map((q) => (typeof q?.question === "string" ? q.question.trim() : ""))
    .filter((q): q is string => !!q);
  if (questions.length) return questions.join("\n");
  const single = payload?.body?.question;
  return typeof single === "string" ? single.trim() : "";
}

/** The states Orca gives a question nobody waits on any more. */
const CLOSED_QUESTION = new Set(["resolved", "cancelled"]);

const textOf = (payload: Payload | undefined) =>
  (payload?.body?.blocks ?? []).flatMap((b) => (b.type === "text" && b.text ? [b.text] : [])).join("\n");

/** Whether the answer to a message stays unread: see `Reply.quiet`. */
function isQuiet(text: string, body: Payload["body"]): boolean {
  // Orca's item mail says when the change it tells of was the person's own; an older Orca says so only in words.
  if (body?.from != null) return !body.from.orchestration?.messages?.some((m) => m.ownerSourced) && !OWNER_ITEM.test(text);
  if (body?.typedBy != null) return false;
  // A wait ("tell me at three", "check again later") runs once, and Run now is the person's: both are read.
  const run = body?.automationRun;
  return isBackgroundRun(text) || body?.origin === "connector" || (!!run && !run.wait && run.trigger !== "manual") || CALLED_BY_MEMBER.test(text);
}

/** A row's place in its chat's journal: sequence, index within it, ordinal. */
export type Place = [number, number, number];

/**
 * How much of a chat the background reader needs: it has seen the older replies already. `from` is where
 * its last look said to go on (none: first look), `since` when it started, `keep` the replies it still
 * holds. The read sets `next` to the `from` of the look after this one, and on a first look that left
 * older replies out, `skipped` to when the oldest message it did read was sent.
 */
export type Look = { since: number; from?: Place; keep?: string[]; next?: Place; skipped?: number };

const COUNTED = `hidden = 0 AND root = 1`;
/** The rows a reply is made of. */
const PARTS = `${COUNTED} AND (kind IN ('turn', 'tool-call', 'diff', 'question') OR (kind = 'message' AND message_role IN ('user', 'assistant')))`;
const BY_PLACE = `ORDER BY sequence DESC, sequence_index DESC, ordinal DESC`;
/** A message a turn answers. `prompt = 1` has its own index, so looking back reads these rows only. */
const ASKED = `${COUNTED} AND prompt = 1 AND kind = 'message' AND message_role = 'user'`;
const place = (row: Row): Place => [Number(row.sequence), Number(row.sequence_index), Number(row.ordinal)];
const earlier = (a: Place, b: Place) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

/**
 * The message to read a chat from, so that what is read is the end of what a full read gives: the last
 * one at or before everything the look needs, the chat's newest turn item included. None: read it all.
 */
async function startOf(sessionId: string, epoch: string, look: Look): Promise<Place | undefined> {
  // A reply with no message before it has a made-up id no row holds: only a full read finds it.
  if (look.keep?.some((id) => id.endsWith(":head"))) return undefined;
  const db = chatDb();
  const find = async (where: string, params: unknown[], tail = `${BY_PLACE} LIMIT 1`) => {
    const [row] = await query(db, `SELECT sequence, sequence_index, ordinal FROM journal_items WHERE session_id = ? AND epoch = ? AND ${where} ${tail}`, [sessionId, epoch, ...params]);
    return row ? place(row) : undefined;
  };
  const before = (at: Place) => find(`${ASKED} AND (sequence, sequence_index, ordinal) <= (?, ?, ?)`, at);
  let from = look.from;
  if (!from) {
    // The first look: from the person's second-to-last message, and from before all that was asked since the start.
    const second = await find(`${ASKED} AND ${byPerson("journal_items")}`, [], `${BY_PLACE} LIMIT 1 OFFSET 1`);
    const old = second && (await find(`${ASKED} AND json_extract(payload_json, '$.observedAt') <= ?`, [look.since]));
    if (!old) return undefined;
    from = earlier(old, second) < 0 ? old : second;
  }
  // The newest turn item through the index of kinds: looking by place opens every row of a long turn, which the read
  // then opens again. One written last but placed earlier only makes the read start further back.
  const turns = await query(
    db,
    `SELECT sequence, sequence_index, ordinal FROM journal_items INDEXED BY journal_items_kind
      WHERE session_id = ? AND epoch = ? AND ${COUNTED} AND kind = 'turn' ORDER BY ordinal DESC LIMIT 1`,
    [sessionId, epoch],
  ).then((rows) => rows.map(place), unindexed);
  const needed = [from, turns ? turns[0] : await find(`${COUNTED} AND kind = 'turn'`, [])];
  // By its own key: sorted, SQLite would walk the whole chat to find it.
  for (const id of look.keep ?? []) needed.push(await find(`item_id = ?`, [id], ""));
  const lowest = needed.filter((p): p is Place => !!p).sort(earlier)[0];
  return before(lowest);
}

/** How many rows a read without a look takes first; each further step takes twice this, so it overshoots little. */
const STEP = 300;

/**
 * The newest `limit` replies of one chat, oldest first. A reply runs from one of the person's
 * messages to the next; its `turn` item says whether the agent has finished.
 *
 * Without a look the chat is read newest first, a step at a time, until it holds `limit` replies and the
 * newest turn item. It is cut at a message, so a reply has one id however far the read went.
 */
export const replies = (sessionId: string, epoch: string, limit = 30, look?: Look): Promise<Reply[]> =>
  together(chatDb(), () => readReplies(sessionId, epoch, limit, look));

async function readReplies(sessionId: string, epoch: string, limit: number, look?: Look, step = STEP, newer: Row[] = []): Promise<Reply[]> {
  const start = look && (await startOf(sessionId, epoch, look));
  const below = newer[0] && place(newer[0]);
  // Only rows that matter for reading, so a long chat costs the same as a short one.
  const older: Row[] = await query(
    chatDb(),
    // Tool calls only mark where narration ends, so their (large) payloads are not loaded.
    `SELECT item_id, kind, message_role, assistant_prose, lifecycle_state,
            CASE WHEN kind IN ('tool-call', 'diff') THEN NULL ELSE payload_json END AS payload_json,
            sequence, sequence_index, ordinal
       FROM journal_items
      WHERE session_id = ? AND epoch = ? AND ${PARTS}${start ? " AND (sequence, sequence_index, ordinal) >= (?, ?, ?)" : ""}${below ? " AND (sequence, sequence_index, ordinal) < (?, ?, ?)" : ""}
      ${BY_PLACE}${look ? "" : ` LIMIT ${step}`}`,
    [sessionId, epoch, ...(start ?? []), ...(below ?? [])],
  );
  const read = older.reverse().concat(newer);
  let rows = read;
  const more = !look && older.length === step;
  const further = () => readReplies(sessionId, epoch, limit, look, 2 * STEP, read);
  if (more) {
    // Rows above the first message here belong to a reply whose message is further back.
    const first = rows.findIndex((r) => r.kind === "message" && r.message_role === "user");
    rows = rows.slice(first);
    // Looked for after the cut: a turn item can stand above its own message.
    if (first < 0 || !rows.some((r) => r.kind === "turn")) return further();
  }
  const running = (turn: Row) => (parse<Payload>(turn.payload_json)?.body?.state ?? String(turn.lifecycle_state ?? "")) === "running";
  if (look) {
    // One message of room behind the newest: its last text may still be coming in, a reply before any message included.
    const asked = rows.filter((r) => r.kind === "message" && r.message_role === "user");
    let next = asked.at(-2) ?? (rows[0] === asked[0] ? asked[0] : undefined);
    // The chat's last answer may still be waiting for its text while its own turn runs: it stays ahead, however many
    // messages follow. An earlier blank one is left, and so is one whose turn ended, so the read does not keep growing.
    const said = rows.findLastIndex((r) => r.kind === "message" && r.message_role === "assistant");
    const own = rows.slice(0, Math.max(0, said)).findLast((r) => r.kind === "turn");
    if (next && own && running(own) && Number(rows[said].assistant_prose) !== 1 && rows.indexOf(next) > said) next = rows.slice(0, said).findLast((r) => asked.includes(r));
    look.next = next ? place(next) : look.from;
    if (start && !look.from && asked[0]) look.skipped = parse<Payload>(asked[0].payload_json)?.observedAt;
  }

  type Draft = { id: string; at: number; prompt: string; fromAgent: boolean; background: boolean; quiet: boolean; steps: Step[]; turnState?: string; interrupts: string[]; interruptIds: string[] };
  const drafts: Draft[] = [];
  let draft: Draft | undefined;
  for (const row of rows) {
    const payload = parse<Payload>(row.payload_json);
    if (row.kind === "message" && row.message_role === "user") {
      const text = textOf(payload);
      const fromAgent = payload?.body?.from != null;
      // What joined a running turn (only then it names one) shares the answer with what the turn was working on.
      const joins: boolean = !fromAgent && !!payload?.turnScope?.turnItemId && draft?.quiet === false;
      draft = { id: String(row.item_id), at: payload?.observedAt ?? 0, prompt: oneLine(text), fromAgent, background: isBackgroundRun(text, payload?.body?.typedBy), quiet: !joins && isQuiet(text, payload?.body), steps: [], interrupts: [], interruptIds: [] };
      drafts.push(draft);
      continue;
    }
    if (!draft) {
      // The window starts mid-turn: keep its replies under an unnamed prompt.
      draft = { id: `${sessionId}:head`, at: payload?.observedAt ?? 0, prompt: "", fromAgent: false, background: false, quiet: false, steps: [], interrupts: [], interruptIds: [] };
      drafts.push(draft);
    }
    if (row.kind === "turn") draft.turnState = payload?.body?.state ?? String(row.lifecycle_state ?? "");
    else if (row.kind === "question") {
      const asked = questionText(payload);
      // Answered (a choice picked) or cancelled: nothing is left to ask. Read where a turn's state is read.
      const state = payload?.body?.state ?? String(row.lifecycle_state ?? "");
      if (asked && !CLOSED_QUESTION.has(state)) draft.interrupts.push(asked), draft.interruptIds.push(String(row.item_id));
    } else if (row.kind === "message" && Number(row.assistant_prose) === 1) draft.steps.push({ kind: "text", text: textOf(payload) });
    else if (row.kind === "tool-call" || row.kind === "diff") draft.steps.push({ kind: "tool" });
  }

  // Orca folds messages sent mid-turn into the running turn, and a new turn's item can land before its
  // prompt, so per-reply turn items can say done too early. The chat's newest turn item says whether
  // the agent is still working at all; auto-read waits for that.
  const newestTurn = rows.findLast((r) => r.kind === "turn");
  const idle = newestTurn ? !running(newestTurn) : true;
  // A turn that is only a question still has something the person must answer.
  const answered = drafts.filter((d) => d.steps.some((s) => s.kind === "text") || d.interrupts.length);
  if (more && answered.length < limit) return further();
  return answered
    .slice(-limit)
    .map((d, i, all) => {
      const { answer, full } = summarize(d.steps);
      // Ready to read aloud: it ends with the agent's text (not a progress note followed by tool calls that
      // moved under a message sent mid-turn), and the agent stopped or the person has written again since.
      const ready = d.steps.at(-1)?.kind === "text" && (idle || d !== drafts.at(-1));
      // A turn with no turn item yet is done once a later prompt exists.
      // When the agent has stopped, every reply is finished, even one whose turn item landed under an earlier prompt.
      const done = idle || (d.turnState ? d.turnState !== "running" : i < all.length - 1);
      // Notes written while working: text that a tool call came after, so it won't grow any more.
      const lastTool = d.steps.findLastIndex((s) => s.kind === "tool");
      const notes = d.steps.slice(0, Math.max(0, lastTool)).flatMap((s) => (s.kind === "text" && s.text.trim() ? [s.text.trim()] : []));
      return { id: `chat:${sessionId}:${d.id}`, conversationId: `chat:${sessionId}`, at: d.at, prompt: d.prompt, fromAgent: d.fromAgent, ...(d.background ? { background: true } : {}), ...(d.quiet ? { quiet: true } : {}), answer, full, done, idle, ready, notes, interrupts: d.interrupts.length ? d.interrupts : undefined, interruptIds: d.interrupts.length ? d.interruptIds : undefined };
    })
    .filter((r) => !isSilent(r.answer));
}

/**
 * When the person last wrote in a chat (agent mail and what Orca sends by itself excluded), in ms; 0 if never. From
 * Telegram does not count: that answer is not read, so it must not cost the person the one that is.
 */
export async function lastAsked(sessionId: string): Promise<number> {
  const mine = `u.hidden = 0 AND u.kind = 'message' AND u.message_role = 'user' AND ${byPerson("u")} AND json_extract(u.payload_json, '$.body.origin') IS NOT 'connector'`;
  const at = "json_extract(u.payload_json, '$.observedAt') AS at";
  // Newest first through the index of the person's messages, so a long chat's older ones stay closed.
  const [row] = await query(
    chatDb(),
    `SELECT MAX(at) AS at FROM (SELECT ${at} FROM journal_items u INDEXED BY journal_items_user_message
      WHERE u.session_id = ? AND u.epoch = (SELECT epoch FROM journal_chat_state WHERE session_id = ?) AND ${mine}
      ORDER BY u.ordinal DESC LIMIT ${NEWEST})`,
    [sessionId, sessionId],
    // An Orca without that index: every one of the person's messages.
  ).catch((error) => (unindexed(error), query(chatDb(), `SELECT MAX(at) AS at FROM (SELECT ${at} FROM journal_items u WHERE u.session_id = ? AND ${mine})`, [sessionId])));
  return Number(row?.at) || 0;
}

/** Every chat's revision in one lookup: session id -> "epoch:last_sequence". */
export const revisions = (): Promise<Map<string, string>> =>
  whileUnwritten("revisions", async () => {
    const rows = await query(chatDb(), `SELECT session_id, epoch, last_sequence FROM journal_chat_state`);
    return new Map(rows.map((r) => [String(r.session_id), `${r.epoch}:${r.last_sequence}`]));
  });

/** Grows with every change to one chat, so polling it costs one indexed lookup. */
export const revision = (sessionId: string): Promise<string> =>
  whileUnwritten(`revision:${sessionId}`, async () => {
    const [row] = await query(chatDb(), `SELECT last_sequence, epoch FROM journal_chat_state WHERE session_id = ?`, [sessionId]);
    return row ? `${row.epoch}:${row.last_sequence}` : "";
  });
