/**
 * The shapes every reply source produces, and the one rule they share for turning an agent's turn
 * into something worth listening to.
 */

export type Source = "chat" | "terminal";

export type Conversation = {
  /** Unique across sources: `chat:<orca session>`, `claude:<session>`, `codex:<session>`. */
  id: string;
  source: Source;
  /** claude, codex, antigravity, … as Orca names them. */
  agent: string;
  title: string;
  /** Last folder of the workspace path, or "" when unknown. */
  place: string;
  /** Full folder path, or "" when unknown; matches a terminal session to the focused workspace. */
  path: string;
  updatedAt: number;
  /** When the person last typed to it (ms), not counting messages from other agents. 0 = never. */
  askedAt: number;
  /** Orca chats here: only runs Orca started itself have asked anything, never the person. */
  background?: boolean;
};

export type Reply = {
  /** Stable for the life of the turn, so the panel can tell a new reply from a longer one. */
  id: string;
  conversationId: string;
  /** When the turn started (ms). */
  at: number;
  /** The start of what the person asked, so a reply can be found again. */
  prompt: string;
  /** True when the prompt came from another agent (Orca's workers and coordinators), not the person. */
  fromAgent: boolean;
  /** Orca chats, here or on a paired server: a run Orca started itself, such as a memory tidy-up, not the person. */
  background?: boolean;
  /** Orca chats, here or on a paired server: what it answers was not said by the person here, so only its questions are read by themselves. */
  quiet?: boolean;
  /** Chats on a paired server: mail that may have joined the turn before it, so it does not take the place of that one's answer. */
  joins?: boolean;
  /** The answer: the agent's text after its last tool call. */
  answer: string;
  /** Everything the agent wrote in the turn, progress notes between tool calls included. */
  full: string;
  /** False while the agent is still working on it. */
  done: boolean;
  /** Orca chats only: false while the agent is still working anywhere in this chat. */
  idle?: boolean;
  /** Orca chats only: the reply ends with the agent's text and the agent moved on (stopped, or the person wrote again). */
  ready?: boolean;
  /** Orca chats only: the agent's notes so far that a tool call followed, so each one is finished. */
  notes?: string[];
  /** Orca chats only: questions the agent asked and is waiting on, in order; each is read once. */
  interrupts?: string[];
  /** Orca chats only: each question's own item id, in the same order, so one asked twice in the same words is still two. */
  interruptIds?: string[];
};

/** Agents coordinating through Orca answer each other with this when there is nothing to say. */
export const isSilent = (answer: string) => /^\s*NO_REPLY\s*$/.test(answer);

/** One thing that happened inside a turn, in order. */
export type Step = { kind: "text"; text: string } | { kind: "tool" };

/**
 * Agents narrate while they work ("Let me check the config…") and then answer. The answer is the
 * text after the last tool call; when a turn ends on a tool call, the last text is the best guess.
 */
export function summarize(steps: Step[]): { answer: string; full: string } {
  const texts = steps.flatMap((s) => (s.kind === "text" && s.text.trim() ? [s.text.trim()] : []));
  const lastTool = steps.findLastIndex((s) => s.kind === "tool");
  const tail = steps.slice(lastTool + 1).flatMap((s) => (s.kind === "text" && s.text.trim() ? [s.text.trim()] : []));
  const answer = (tail.length ? tail : texts.slice(-1)).join("\n\n");
  return { answer, full: texts.join("\n\n") };
}

/** How the prompts of the runs Orca starts itself open: a memory tidy-up and a look around. */
export const BACKGROUND_RUN_OPENINGS = ["Tidy-up: tidy your memory", "Look around: find what is waiting on your owner"];

/**
 * Whether a message is Orca's own run prompt, judged on the text as written, from its very start.
 * `typedBy` is Orca's mark of who typed a message: a marked one is the person's, also when they pasted
 * such a prompt. A paired server's entries carry no such mark, so there only the words tell.
 */
export const isBackgroundRun = (text: string, typedBy?: unknown) => typedBy == null && BACKGROUND_RUN_OPENINGS.some((opening) => text.startsWith(opening));

/** How Orca words a group turn that another member asked for, not the person. */
export const CALLED_BY_MEMBER = /\n<\/quoted_room_history>\n\n[^\n]* mentioned you with @/;
/** How Orca words the mail about what the person did to an item. */
export const OWNER_ITEM = /^──── From: ORCA:ITEMS [^\n]*\nSubject: Your owner /;

/** The newest finished reply to the person, else their newest; a run's only when the chat holds nothing else. */
export function latestReply(replies: Reply[], finished: (reply: Reply) => boolean): Reply | undefined {
  const own = replies.filter((r) => !r.background);
  const from = own.length ? own : replies;
  return from.findLast(finished) ?? from.at(-1);
}

/** A prompt shown as one short line. */
export function oneLine(text: string, max = 140): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

/** Orca workspace ids look like "<uuid>::<path>"; folder workspaces have no path. */
export function pathOf(workspaceOrPath: string | null | undefined): string {
  if (!workspaceOrPath || workspaceOrPath.startsWith("folder:")) return "";
  return (workspaceOrPath.includes("::") ? workspaceOrPath.split("::").pop()! : workspaceOrPath).replace(/\/+$/, "");
}

/** "/workspace/sample" -> "sample"; Orca workspace ids look like "<uuid>::<path>". */
export function placeOf(workspaceOrPath: string | null | undefined): string {
  if (!workspaceOrPath) return "";
  const path = workspaceOrPath.includes("::") ? workspaceOrPath.split("::").pop()! : workspaceOrPath;
  if (path.startsWith("folder:")) return "";
  return path.replace(/\/+$/, "").split("/").pop() ?? "";
}
