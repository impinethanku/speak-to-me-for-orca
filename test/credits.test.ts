import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  READMES,
  addPullRequest,
  addToRelease,
  readPr,
  skipReason,
} from "../scripts/credits.mjs";

const REPO = "impinethanku/speak-to-me-for-orca";
const OWNER = "impinethanku";
const EN = READMES["README.md"];
const KO = READMES["README.ko.md"];
const ZH = READMES["README.zh-CN.md"];
const url = (n: number) => `https://github.com/${REPO}/pull/${n}`;
const pr = (n: number, title: string, login = "espetro", labels: string[] = ["enhancement"]) => ({ number: n, title, login, labels });
const entry = (p: ReturnType<typeof pr>) => ({ url: url(p.number), login: p.login, number: p.number });
const link = (n: number) => `[#${n}](${url(n)})`;
// A line for one author, with their pull requests: in a README and in release notes.
const readmeLine = (p: ReturnType<typeof pr>, ...more: number[]) => `- [@${p.login}](https://github.com/${p.login}): ${[p.number, ...more].map(link).join(", ")}`;
const releaseLine = (p: ReturnType<typeof pr>, ...more: number[]) => `- @${p.login}: ${[p.number, ...more].map(link).join(", ")}`;
const P14 = pr(14, "Offline voices on every OS");
const P15 = pr(15, "Stop the player when the panel closes", "zed", ["bug"]);
const readme = (body: string) => `# Title\n\n## Feedback\n\nIssues welcome.\n\n## Credits\n\n${body}\n`;
const LEAD = EN.lead;
// The tests that add pull requests to copies of the real READMEs take numbers past every one those
// READMEs list, so the lines merged since never make a test's pull request "already listed".
const LISTED = Object.keys(READMES).flatMap((file) =>
  [...readFileSync(join(import.meta.dirname, "..", file), "utf8").matchAll(/\/pull\/(\d+)\)/g)].map((m) => Number(m[1])),
);
const NEW = 1 + Math.max(0, ...LISTED);

test("skipReason credits people and skips bots, the owner and odd names", () => {
  assert.equal(skipReason("espetro", "User", OWNER), "");
  assert.equal(skipReason("devin-ai-integration[bot]", "Bot", OWNER), "bot");
  assert.equal(skipReason("renovate[bot]", "User", OWNER), "bot");
  assert.equal(skipReason("helper", "Bot", OWNER), "bot");
  assert.equal(skipReason("ImPineThankU", "User", OWNER), "repository owner");
  assert.equal(skipReason("", "User", OWNER), "no login");
  assert.equal(skipReason("bad name", "User", OWNER), "not a GitHub user name");
  assert.equal(skipReason("-lead", "User", OWNER), "not a GitHub user name");
  assert.equal(skipReason("a--b", "User", OWNER), "not a GitHub user name");
});

const HOSTILE = [
  "](https://evil.example) click",
  "[x](javascript:alert(1))",
  "<img src=x onerror=alert(1)>",
  "<!-- hide",
  "a | b | c",
  "`rm -rf ~` $(whoami) ${{ secrets.GITHUB_TOKEN }} \"; echo pwned; \"",
  "thanks @impinethanku and @everyone, see #1",
  "line one\nline two\r\n- [@someone](https://evil.example): [#2](https://evil.example)",
  "## heading\n```\nfence",
  "rtl \u202etxt.exe zero\u200bwidth",
];

test("addPullRequest starts the lead-in and list at the end of the Credits section", () => {
  const out = addPullRequest(readme("Built on Whalesong."), entry(P14), EN);
  assert.equal(out, readme(`Built on Whalesong.\n\n${LEAD}\n\n${readmeLine(P14)}`));
});

test("addPullRequest appends in merge order and lists a pull request once", () => {
  let out = addPullRequest(readme("Built on Whalesong."), entry(P14), EN);
  out = addPullRequest(out, entry(P15), EN);
  const late = pr(20, "Later one", "abby", ["documentation"]);
  out = addPullRequest(out, entry(late), EN);
  assert.equal(addPullRequest(out, entry(P14), EN), out);
  // A new pull request by someone listed goes after their numbers; the order of the authors stays.
  const again = addPullRequest(out, entry(pr(21, "More from espetro")), EN);
  assert.equal(again, out.replace(readmeLine(P14), readmeLine(P14, 21)));
  assert.equal(addPullRequest(again, entry(pr(21, "More from espetro")), EN), again);
  assert.equal(
    out,
    readme(`Built on Whalesong.\n\n${LEAD}\n\n${[P14, P15, late].map((p) => readmeLine(p)).join("\n")}`),
  );
  assert.equal(out.split(LEAD).length, 2);
  // #14 does not hide #140.
  assert.notEqual(addPullRequest(out, entry(pr(140, "Another")), EN), out);
});

test("addPullRequest writes the Korean lead-in with the same title and leaves later sections alone", () => {
  const text = "## 만든 사람들\n\nWhalesong을 바탕으로 만들었습니다.\n\n\n## 다음\n\n그대로.\n";
  const out = addPullRequest(text, entry(P14), KO);
  assert.equal(
    out,
    `## 만든 사람들\n\nWhalesong을 바탕으로 만들었습니다.\n\n풀 리퀘스트를 보내 주신 분들께도 감사드립니다:\n\n${readmeLine(P14)}\n\n## 다음\n\n그대로.\n`,
  );
  assert.equal(addPullRequest(out, entry(P14), KO), out);
});

test("addPullRequest writes the Chinese lead-in with the same title and leaves later sections alone", () => {
  const text = "## 致谢\n\n基于 Whalesong 构建。\n\n\n## 下一节\n\n保持不变。\n";
  const out = addPullRequest(text, entry(P14), ZH);
  assert.equal(
    out,
    `## 致谢\n\n基于 Whalesong 构建。\n\n也感谢每一位提交 pull request 的人：\n\n${readmeLine(P14)}\n\n## 下一节\n\n保持不变。\n`,
  );
  assert.equal(addPullRequest(out, entry(P14), ZH), out);
});

test("every README in the repository gets credits, and they all list the same pull requests", () => {
  const root = join(import.meta.dirname, "..");
  assert.deepEqual(readdirSync(root).filter((f) => /^README.*\.md$/.test(f)).sort(), Object.keys(READMES).sort());
  // Each author with their numbers: what a line says about a pull request is in the README's own language.
  const listed = (file: string) =>
    readFileSync(join(root, file), "utf8")
      .split(/\r?\n/)
      .filter((l) => l.startsWith("- ") && l.includes(`](https://github.com/${REPO}/pull/`))
      .map((l) => [l.match(/^- \[@([^\]]+)\]/)?.[1], ...[...l.matchAll(/\[#(\d+)\]\(([^)]+)\)/g)].map((m) => `${m[1]} ${m[2]}`)]);
  assert.ok(listed("README.md").length > 0);
  for (const file of Object.keys(READMES)) assert.deepEqual(listed(file), listed("README.md"), file);
});

test("addPullRequest keeps CRLF files CRLF and refuses a missing heading", () => {
  const out = addPullRequest(readme("Built on Whalesong.").replace(/\n/g, "\r\n"), entry(P14), EN);
  assert.ok(!/[^\r]\n/.test(out));
  assert.throws(() => addPullRequest("# Nothing here\n", entry(P14), EN), /heading not found/);
});

test("addPullRequest puts the number at the end of a line that says what each pull request added", () => {
  const told = `- [@espetro](https://github.com/espetro): offline voices (${link(14)}), reading questions aloud (${link(16)})`;
  const out = addPullRequest(readme(`${LEAD}\n\n${told}\n${readmeLine(P15)}`), entry(pr(21, "T")), EN);
  assert.equal(out, readme(`${LEAD}\n\n${told}, ${link(21)}\n${readmeLine(P15)}`));
  assert.equal(addPullRequest(out, entry(pr(21, "T")), EN), out);
});

test("addPullRequest finds an author's line in any letter case and keeps what was written after the numbers", () => {
  const body = `${LEAD}\n\n${readmeLine(P14)} (thank you!)\n${readmeLine(P15)}`;
  const out = addPullRequest(readme(body), entry(pr(21, "T", "Espetro")), EN);
  assert.equal(out, readme(`${LEAD}\n\n${readmeLine(P14, 21)} (thank you!)\n${readmeLine(P15)}`));
  // A user name that another one begins with is a different person.
  const longer = addPullRequest(out, entry(pr(22, "T", "zed-2")), EN);
  assert.ok(longer.includes(`${readmeLine(P15)}\n${readmeLine(pr(22, "T", "zed-2"))}`), longer);
});

test("addPullRequest puts the number with the author's credit links, not with what was written after them", () => {
  // Inline code, or prose, that looks like a credit link is what a person wrote.
  for (const after of [` \`${link(99)}\``, ` (not ${link(99)})`]) {
    const body = `${LEAD}\n\n${readmeLine(P14)}${after}`;
    assert.equal(addPullRequest(readme(body), entry(pr(21, "T")), EN), readme(`${LEAD}\n\n${readmeLine(P14, 21)}${after}`));
  }
});

test("addPullRequest does not count a link written as code, and adds that pull request once", () => {
  for (const after of [` \`${link(99)}\``, ` \`\`an example: ${link(99)}\`\``, `\n\n\`\`\`md\n${link(99)}\n\`\`\``]) {
    // On the author's own line or elsewhere in the section, and for an author with a line or without one.
    const body = `${LEAD}\n\n${readmeLine(P14)}${after}`;
    for (const item of [entry(pr(99, "T")), entry(pr(99, "T", "zed"))]) {
      const out = addPullRequest(readme(body), item, EN);
      assert.notEqual(out, readme(body), after);
      assert.equal(addPullRequest(out, item, EN), out, after);
    }
  }
});

test("addPullRequest leaves a pull request the section already links, however the lines were changed by hand", () => {
  const start = `- [@espetro](https://github.com/espetro): `;
  for (const list of [
    `${start}${link(14)} and ${link(15)}`,
    `${start}${link(14)}; ${link(15)}`,
    `${start}${link(14)} (first!), ${link(15)}`,
    `${start}**${link(14)}**, ${link(15)}`,
    `${start}${link(14)},\n  ${link(15)}`,
    `${start}${link(14)}\n${start}${link(15)}`,
  ]) {
    const text = readme(`${LEAD}\n\n${list}`);
    for (const n of [14, 15]) assert.equal(addPullRequest(text, entry(pr(n, "T")), EN), text, list);
    const out = addPullRequest(text, entry(pr(21, "T")), EN);
    assert.notEqual(out, text, list);
    assert.equal(addPullRequest(out, entry(pr(21, "T")), EN), out, list);
  }
});

test("addPullRequest keeps hand edits to the list and only appends", () => {
  const list = `- **Feat** [Hand written](https://github.com/x/y/pull/3) by @abby (thanks!)\n- a note someone added`;
  const body = `Built on Whalesong.\n\n${LEAD}\n\n${list}\n\nClosing words.`;
  const out = addPullRequest(readme(body), entry(P14), EN);
  assert.equal(out, readme(`Built on Whalesong.\n\n${LEAD}\n\n${list}\n${readmeLine(P14)}\n\nClosing words.`));
});

test("addPullRequest fills a lead-in that has no list yet", () => {
  assert.equal(
    addPullRequest(readme(LEAD), entry(P14), EN),
    readme(`${LEAD}\n\n${readmeLine(P14)}`),
  );
});

test("addPullRequest follows a lead-in a person reworded and a list with blank lines between items", () => {
  const reworded = `${LEAD} (huge thanks!)\n\n- first by hand\n\n- second by hand\n\nClosing words.`;
  const out = addPullRequest(readme(reworded), entry(P14), EN);
  assert.equal(out, readme(`${LEAD} (huge thanks!)\n\n- first by hand\n\n- second by hand\n${readmeLine(P14)}\n\nClosing words.`));
  assert.equal(out.split(LEAD).length, 2);
});

test("addPullRequest adds to the list of this repository's pull requests when the lead-in was rewritten", () => {
  const list = `${readmeLine(P14)}\n- **Docs** [By hand](${url(3)}) by @abby`;
  const body = `Built on Whalesong.\n\nThanks to everyone who sent a pull request:\n\n${list}\n\nClosing words.`;
  const out = addPullRequest(readme(body), entry(P15), EN);
  assert.equal(
    out,
    readme(`Built on Whalesong.\n\nThanks to everyone who sent a pull request:\n\n${list}\n${readmeLine(P15)}\n\nClosing words.`),
  );
  assert.ok(!out.includes(LEAD));
  // The same for the Korean README, with the lead-in gone altogether.
  const ko = `## 만든 사람들\n\nWhalesong을 바탕으로 만들었습니다.\n\n${readmeLine(P14)}\n\n## 다음\n`;
  assert.equal(addPullRequest(ko, entry(P15), KO), `## 만든 사람들\n\nWhalesong을 바탕으로 만들었습니다.\n\n${readmeLine(P14)}\n${readmeLine(P15)}\n\n## 다음\n`);
  // A list of another repository's pull requests, or an example in a code fence, is not that list.
  const other = `Thanks to everyone who sent a pull request:\n\n- [Elsewhere](https://github.com/x/y/pull/3) by @abby`;
  assert.equal(addPullRequest(readme(other), entry(P15), EN), readme(`${other}\n\n${LEAD}\n\n${readmeLine(P15)}`));
  const example = `Like this:\n\n\`\`\`md\n${readmeLine(P14)}\n\`\`\``;
  assert.equal(addPullRequest(readme(example), entry(P15), EN), readme(`${example}\n\n${LEAD}\n\n${readmeLine(P15)}`));
});

test("addPullRequest and addToRelease put the list after a sentence someone wrote under the lead-in or heading", () => {
  const out = addPullRequest(readme(`${LEAD}\nA sentence of my own.`), entry(P14), EN);
  assert.equal(out, readme(`${LEAD}\nA sentence of my own.\n\n${readmeLine(P14)}`));
  const item = entry(P14);
  assert.equal(
    addToRelease("Notes\n\n**Contributors**\nThanks to everyone who helped!\n", [item]),
    `Notes\n\n**Contributors**\nThanks to everyone who helped!\n\n${releaseLine(P14)}\n`,
  );
});

test("addPullRequest ignores headings and example lines inside code fences", () => {
  const text = "## Credits\n\nText.\n\n```md\n## not a section\n```\n\n## Next\n";
  assert.equal(
    addPullRequest(text, entry(P14), EN),
    `## Credits\n\nText.\n\n\`\`\`md\n## not a section\n\`\`\`\n\n${LEAD}\n\n${readmeLine(P14)}\n\n## Next\n`,
  );
  const example = `## Credits\n\n\`\`\`md\n${LEAD}\n${readmeLine(P14)}\n\`\`\`\n`;
  const out = addPullRequest(example, entry(P14), EN);
  assert.equal(out, `${example}\n${LEAD}\n\n${readmeLine(P14)}\n`);
  const unclosed = addPullRequest("## Credits\n\n```\n\n## Next\n\nTail.\n", entry(P14), EN);
  assert.ok(unclosed.startsWith(`## Credits\n\n\`\`\`\n\n${LEAD}\n\n${readmeLine(P14)}\n\n## Next\n`));
});

test("addToRelease adds a Contributors list at the bottom and nothing twice", () => {
  const items = [P14, P15].map(entry);
  const body = "## 1.5.0\n\n- Something new\n";
  const out = addToRelease(body, items);
  assert.equal(out, `${body}\n**Contributors**\n${releaseLine(P14)}\n${releaseLine(P15)}`);
  assert.equal(addToRelease(out, items), out);
  assert.equal(addToRelease(body, []), body);
  assert.equal(addToRelease("", items.slice(0, 1)), `**Contributors**\n${releaseLine(P14)}`);
  // No newline at the end of the body.
  assert.equal(addToRelease("Notes", items.slice(0, 1)), `Notes\n\n**Contributors**\n${releaseLine(P14)}`);
  // Only the missing one is added to an existing list, hand edits stay.
  const hand = `${body}\n**Contributors**\n${releaseLine(P14)}\n- @friend: thanks for the idea\n`;
  assert.equal(addToRelease(hand, items), `${body}\n**Contributors**\n${releaseLine(P14)}\n- @friend: thanks for the idea\n${releaseLine(P15)}\n`);
  assert.equal(addToRelease("a\r\nb\r\n", items.slice(0, 1)), `a\r\nb\r\n\r\n**Contributors**\r\n${releaseLine(P14)}`);
});

test("addToRelease has one line for each author and leaves a list of titles as it was written", () => {
  const more = entry(pr(21, "T"));
  assert.equal(addToRelease("Notes", [entry(P14), entry(P15), more]), `Notes\n\n**Contributors**\n${releaseLine(P14, 21)}\n${releaseLine(P15)}`);
  // Added later, the number goes on the author's line.
  const listed = `**Contributors**\n${releaseLine(P14)}\n${releaseLine(P15)}\n`;
  assert.equal(addToRelease(listed, [more]), `**Contributors**\n${releaseLine(P14, 21)}\n${releaseLine(P15)}\n`);
  // A line that names titles, as older notes do, stays as it is: its pull request counts as listed and a new
  // one of the same author gets a line of its own, which the next one then joins.
  const old = `**Contributors**\n- @espetro: [Offline voices](${url(14)}) (#14)`;
  assert.equal(addToRelease(old, [entry(P14)]), old);
  const added = addToRelease(old, [entry(P14), more, entry(pr(22, "T"))]);
  assert.equal(added, `${old}\n${releaseLine(pr(21, "T"), 22)}`);
});

test("addToRelease changes no line after the Contributors list, and looks no further than the next heading", () => {
  const list = `**Contributors**\n${releaseLine(P15)}\n\n- @friend: thanks for the idea`;
  // A line of nothing but numbers by the same author, in a section after the list.
  for (const next of ["## Fixes", "**Fixes**"]) {
    const rest = `\n\n${next}\n\n${releaseLine(P14)}\n`;
    const out = addToRelease(`${list}${rest}`, [entry(pr(21, "T"))]);
    assert.equal(out, `${list}\n${releaseLine(pr(21, "T"))}${rest}`);
    // A link under the next heading is not one in the Contributors section. One under a bold title may be.
    const added = addToRelease(out, [entry(P14)]);
    assert.equal(added, next === "**Fixes**" ? out : `${list}\n${releaseLine(pr(21, "T"), 14)}${rest}`);
    assert.equal(addToRelease(added, [entry(P14), entry(pr(21, "T"))]), added);
  }
});

test("addToRelease looks through the whole Contributors section, subheadings and several lists included", () => {
  for (const body of [
    `**Contributors**\n\n### Code\n\n${releaseLine(P14)}\n\n### Docs\n\n${releaseLine(P15)}\n`,
    `**Contributors**\n\n${releaseLine(P14)}\n\nDocs:\n\n${releaseLine(P15)}\n`,
    `**Contributors**\n\n${releaseLine(P14)}\n\n  More about it.\n\n${releaseLine(P15)}\n`,
    `**Contributors**\nThanks to ${link(14)} and ${link(15)}!\n`,
    `**Contributors**\n\n**Code**\n\n${releaseLine(P14)}\n\n**Docs**\n\n${releaseLine(P15)}\n`,
    `**Contributors**\n${releaseLine(P14)}\n\n**Thank you all!**\n\n${releaseLine(P15)}\n`,
    // A backtick with no partner hides nothing in the next item, row or quote.
    `**Contributors**\n1. a \` key\n2. ${link(14)} ${link(15)} \`\n`,
    `**Contributors**\n- a \` key\n- ${link(14)} ${link(15)} \`\n`,
    `**Contributors**\n> a \` key\n> ${link(14)} ${link(15)} \`\n`,
  ]) {
    assert.equal(addToRelease(body, [entry(P14), entry(P15)]), body);
    const out = addToRelease(body, [entry(P14), entry(P15), entry(pr(22, "T", "abby"))]);
    assert.equal(out.split(link(22)).length, 2, out);
    for (const n of [14, 15]) assert.equal(out.split(link(n)).length, 2, out);
    assert.equal(addToRelease(out, [entry(P14), entry(P15), entry(pr(22, "T", "abby"))]), out);
  }
});

test("addToRelease adds a new author to the first list, also after a sentence or a subheading", () => {
  for (const intro of ["Thanks to:", "### Code"]) {
    const body = `**Contributors**\n\n${intro}\n\n${releaseLine(P14)}\n`;
    assert.equal(addToRelease(body, [entry(P15)]), `${body}${releaseLine(P15)}\n`);
  }
});

test("addToRelease does not use the list of a bold title after an empty Contributors section", () => {
  for (const gap of ["\n\n", "\n"]) {
    const rest = `**Notes**\n\n${releaseLine(P14)}\n`;
    const out = addToRelease(`**Contributors**${gap}${rest}`, [entry(pr(21, "T"))]);
    assert.equal(out, `**Contributors**\n\n${releaseLine(pr(21, "T"))}\n\n${rest}`);
    assert.equal(addToRelease(out, [entry(pr(21, "T"))]), out);
  }
});

test("addToRelease keeps a new line inside an empty Contributors section that a heading follows", () => {
  const rest = `\n\n## Fixes\n\n${releaseLine(P14)}\n`;
  const out = addToRelease(`**Contributors**${rest}`, [entry(pr(21, "T"))]);
  assert.equal(out, `**Contributors**\n\n${releaseLine(pr(21, "T"))}${rest}`);
  assert.equal(addToRelease(out, [entry(pr(21, "T"))]), out);
});

test("addToRelease does not count a link written as code", () => {
  for (const code of [`\`${link(14)}\``, `\`\`\`md\n${releaseLine(P14)}\n\`\`\``]) {
    const out = addToRelease(`**Contributors**\n\n${code}\n`, [entry(P14)]);
    assert.equal(out.split(link(14)).length, 3, out);
    assert.equal(addToRelease(out, [entry(P14)]), out);
  }
});

test("addToRelease ignores a Contributors heading inside a code fence", () => {
  const body = "Use:\n```md\n**Contributors**\n```\n";
  const item = entry(P14);
  assert.equal(addToRelease(body, [item]), `${body}\n**Contributors**\n${releaseLine(P14)}`);
});

test("addToRelease lists a pull request that the notes link to on another line", () => {
  const items = [P14, P15].map(entry);
  const body = `## 1.5.0\n\n- Offline voices ([#14](${url(14)}))\n`;
  const out = addToRelease(body, items);
  assert.equal(out, `${body}\n**Contributors**\n${releaseLine(P14)}\n${releaseLine(P15)}`);
  assert.equal(addToRelease(out, items), out);
  // Every pull request linked from the notes: the list still comes.
  const linked = `${body}- Stop the player ([#15](${url(15)}))\n`;
  assert.equal(addToRelease(linked, items), `${linked}\n**Contributors**\n${releaseLine(P14)}\n${releaseLine(P15)}`);
});

test("readPr reads an event payload and an API object the same way", () => {
  const api = { number: 14, title: "T", user: { login: "espetro", type: "User" }, labels: [{ name: "bug" }], merged_at: "2026-12-01T00:00:00Z", base: { ref: "main" }, merge_commit_sha: "abc" };
  const a = readPr(api);
  assert.deepEqual(readPr({ action: "closed", pull_request: { ...api, merged: true } }), { ...a, merged: true });
  assert.equal(a.merged, true);
  assert.equal(readPr({ ...api, merged_at: null }).merged, false);
  assert.throws(() => readPr({ title: "no number" }), /number/);
});

// --- the command line, on copies of the real files ---

// The tests' git only ever touches their own temporary repositories. A git hook that runs `npm test` (pre-commit,
// pre-push) sets GIT_DIR, GIT_WORK_TREE and GIT_INDEX_FILE to the real repository, and a global config can add hooks
// (core.hooksPath) and templates (init.templateDir). So every git and every run here gets the environment without
// git's own variables, and a global config that is empty.
const EMPTY_CONFIG = join(mkdtempSync(join(tmpdir(), "credits-gitconfig-")), "gitconfig");
writeFileSync(EMPTY_CONFIG, "");
after(() => rmSync(dirname(EMPTY_CONFIG), { recursive: true, force: true }));
const cleanEnv = () => {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined && !/^GIT_/i.test(key)) env[key] = value;
  return { ...env, GIT_CONFIG_GLOBAL: EMPTY_CONFIG };
};
/** git in one of the tests' own folders. */
const gitIn = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, encoding: "utf8", env: cleanEnv(), stdio: ["ignore", "pipe", "pipe"] }).trim();

const sandbox = (fn: (dir: string, run: (...args: string[]) => string, put: (name: string, data: unknown) => string) => void) => {
  const dir = mkdtempSync(join(tmpdir(), "credits-"));
  try {
    mkdirSync(join(dir, "scripts"));
    cpSync(join(import.meta.dirname, "../scripts/credits.mjs"), join(dir, "scripts/credits.mjs"));
    for (const file of Object.keys(READMES)) cpSync(join(import.meta.dirname, "..", file), join(dir, file));
    const run = (...args: string[]) =>
      execFileSync(process.execPath, [join(dir, "scripts/credits.mjs"), ...args], { encoding: "utf8", env: cleanEnv(), stdio: ["ignore", "pipe", "pipe"] });
    const put = (name: string, data: unknown) => {
      const path = join(dir, name);
      writeFileSync(path, typeof data === "string" ? data : JSON.stringify(data));
      return path;
    };
    fn(dir, run, put);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const api = (n: number, title: string, login: string, labels: string[], extra: Record<string, unknown> = {}) => ({
  number: n,
  title,
  user: { login, type: "User" },
  labels: labels.map((name) => ({ name })),
  merged: true,
  merged_at: `2026-12-${String(n).padStart(2, "0")}T00:00:00Z`,
  base: { ref: "main" },
  merge_commit_sha: String(n).padStart(40, "0"),
  ...extra,
});

test("the real READMEs list each pull request once, in merge order, through the command line", () => {
  sandbox((dir, run, put) => {
    const go = (p: unknown, name = "pr.json") => run("readme", "--pr-json", put(name, p), "--owner", OWNER, "--repo", REPO);
    const first = pr(NEW, P14.title, "newcomer", ["enhancement"]);
    const second = pr(NEW + 1, P15.title, "zed", ["bug"]);
    assert.match(go({ action: "closed", pull_request: api(NEW, P14.title, "newcomer", ["enhancement"]) }), /README\.md: added/);
    assert.match(go(api(NEW + 1, P15.title, "zed", ["bug"])), /README\.md: added/);
    const read = () => Object.keys(READMES).map((f) => readFileSync(join(dir, f), "utf8"));
    const once = read();
    assert.match(go(api(NEW, P14.title, "newcomer", ["enhancement"])), /already listed/);
    // Bots, the owner, unmerged and other-branch pull requests change nothing.
    assert.match(go(api(30, "Bump", "dependabot[bot]", [], { user: { login: "dependabot[bot]", type: "Bot" } })), /skipped/);
    assert.match(go(api(31, "Mine", OWNER, [])), /skipped/);
    assert.throws(() => go(api(32, "Open", "abby", [], { merged: false, merged_at: null })), /not a pull request merged/);
    assert.throws(() => go(api(33, "Elsewhere", "abby", [], { base: { ref: "dev" } })), /not a pull request merged/);
    assert.deepEqual(read(), once);
    for (const [i, file] of Object.keys(READMES).entries()) {
      const text = once[i];
      const heading = READMES[file as keyof typeof READMES].heading;
      const section = text.slice(text.indexOf(`\n${heading}\n`) + heading.length + 1).split(/\n#{1,2} /)[0];
      // After the lines already there, which stay as they were, in the order they were merged, each once.
      const real = readFileSync(join(import.meta.dirname, "..", file), "utf8");
      const listed = (t: string) =>
        t.slice(t.indexOf(`\n${heading}\n`) + heading.length + 1).split(/\n#{1,2} /)[0].split("\n").filter((l) => l.startsWith("- "));
      assert.deepEqual(listed(text), [...listed(real), readmeLine(first), readmeLine(second)]);
      assert.ok(section.trimEnd().endsWith(`\n${readmeLine(first)}\n${readmeLine(second)}`), section.slice(-400));
      for (const n of [NEW, NEW + 1]) assert.equal(text.split(`(${url(n)})`).length, 2, `${file} lists #${n} once`);
      assert.ok(section.includes(`\n\n${READMES[file as keyof typeof READMES].lead}\n\n`));
      assert.equal(text.split(READMES[file as keyof typeof READMES].lead).length, 2, file);
    }
  });
});

test("someone the real READMEs already list gets the number on their line", () => {
  sandbox((dir, run, put) => {
    const lineOf = (text: string) => text.split(/\r?\n/).find((l) => l.startsWith("- [@espetro]("));
    const before = Object.keys(READMES).map((f) => readFileSync(join(dir, f), "utf8"));
    run("readme", "--pr-json", put("pr.json", api(NEW, "T", "espetro", [])), "--owner", OWNER, "--repo", REPO);
    for (const [i, file] of Object.keys(READMES).entries()) {
      const line = lineOf(before[i]);
      assert.ok(line, `${file} lists espetro`);
      assert.equal(readFileSync(join(dir, file), "utf8"), before[i].replace(line, `${line}, ${link(NEW)}`), file);
    }
  });
});

test("the command line leaves every README alone when one heading is missing", () => {
  for (const broken of Object.keys(READMES)) {
    sandbox((dir, run, put) => {
      writeFileSync(join(dir, broken), "# No credits here\n");
      const read = () => Object.keys(READMES).map((f) => readFileSync(join(dir, f), "utf8"));
      const before = read();
      // A pull request no README lists, so a write to any would show.
      for (const text of before) assert.ok(!text.includes(`(${url(NEW)})`));
      assert.throws(() => run("readme", "--pr-json", put("pr.json", api(NEW, "T", "espetro", [])), "--owner", OWNER, "--repo", REPO), /heading not found/);
      assert.deepEqual(read(), before, broken);
    });
  }
});

test("the readme command needs --owner and writes nothing without it", () => {
  sandbox((dir, run, put) => {
    const read = () => Object.keys(READMES).map((f) => readFileSync(join(dir, f), "utf8"));
    const before = read();
    const json = put("pr.json", api(31, "Mine", OWNER, []));
    assert.throws(() => run("readme", "--pr-json", json, "--repo", REPO), /--owner is required/);
    assert.throws(() => run("readme", "--pr-json", json, "--owner", "", "--repo", REPO), /--owner is required/);
    assert.deepEqual(read(), before);
  });
});

test("the command line works when started through a symbolic link to its folder", (t) => {
  sandbox((dir, _run, put) => {
    // macOS temporary folders sit behind a link like this one.
    const outer = mkdtempSync(join(tmpdir(), "credits-link-"));
    try {
      const link = join(outer, "link");
      try {
        symlinkSync(dir, link, "dir");
      } catch {
        t.skip("symbolic links cannot be made here");
        return;
      }
      const run = (...args: string[]) =>
        execFileSync(process.execPath, [join(link, "scripts/credits.mjs"), ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      assert.throws(() => run(), /usage/);
      const out = run("readme", "--pr-json", put("pr.json", api(NEW, P14.title, "espetro", ["enhancement"])), "--owner", OWNER, "--repo", REPO);
      assert.match(out, new RegExp(`README\\.md: added #${NEW}\\b`));
      for (const file of Object.keys(READMES)) assert.ok(readFileSync(join(dir, file), "utf8").includes(`(${url(NEW)})`), file);
    } finally {
      rmSync(outer, { recursive: true, force: true });
    }
  });
});

test("nothing a pull request says is written, through the command line", () => {
  sandbox((dir, run, put) => {
    for (const [i, title] of HOSTILE.entries()) {
      run("readme", "--pr-json", put("pr.json", api(NEW + i, title, "newcomer", [title])), "--owner", OWNER, "--repo", REPO);
    }
    const line = readmeLine(pr(NEW, "", "newcomer"), ...HOSTILE.slice(1).map((_, i) => NEW + 1 + i));
    for (const file of Object.keys(READMES)) {
      const before = readFileSync(join(import.meta.dirname, "..", file), "utf8");
      const after = readFileSync(join(dir, file), "utf8");
      // Exactly one line more, holding the user name and the numbers.
      const old = new Set(before.split(/\r?\n/));
      assert.deepEqual(after.split(/\r?\n/).filter((l) => !old.has(l)), [line], file);
    }
    assert.throws(() => run("readme", "--pr-json", put("pr.json", api(5, "T", "espetro", [])), "--owner", OWNER, "--repo", "bad repo"), /repository name/);
  });
});

test("release notes list outside pull requests merged since the previous tag, once", () => {
  sandbox((dir, run, put) => {
    const git = (...a: string[]) => gitIn(dir, ...a);
    git("init", "-q", "-b", "main");
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "t");
    git("config", "commit.gpgsign", "false");
    const commit = (msg: string) => {
      git("commit", "-q", "--allow-empty", "-m", msg);
      return git("rev-parse", "HEAD");
    };
    commit("first");
    git("tag", "v1.0.0");
    const old = commit("old pr (#10)");
    git("tag", "-a", "v1.1.0-rc1", "-m", "rc");
    const sha14 = commit("Offline voices (#14)");
    const sha15 = commit("Stop the player (#15)");
    const shaBot = commit("Bump (#16)");
    const shaMine = commit("Mine (#17)");
    git("tag", "-a", "v1.1.0", "-m", "release");
    const after = commit("after the release (#18)");
    const prs = [
      [api(15, P15.title, "zed", ["bug"], { merge_commit_sha: sha15, merged_at: "2026-12-05T00:00:00Z" }), api(14, P14.title, "espetro", ["enhancement"], { merge_commit_sha: sha14, merged_at: "2026-12-04T00:00:00Z" })],
      [
        api(10, "Old one", "abby", [], { merge_commit_sha: old, merged_at: "2026-12-01T00:00:00Z" }),
        api(16, "Bump", "dependabot[bot]", [], { merge_commit_sha: shaBot, user: { login: "dependabot[bot]", type: "Bot" } }),
        api(17, "Mine", OWNER, [], { merge_commit_sha: shaMine }),
        api(18, "After", "late", [], { merge_commit_sha: after }),
        api(19, "Closed unmerged", "nope", [], { merged: false, merged_at: null, merge_commit_sha: sha14 }),
      ],
    ];
    const notes = "## 1.1.0\n\nWhat changed.\n";
    const bodyFile = put("body.md", notes);
    const go = (body: string, out: string, tag = "v1.1.0") =>
      run("release", "--tag", tag, "--prs", join(dir, "prs.json"), "--body", body, "--out", join(dir, out), "--owner", OWNER, "--repo", REPO);
    put("prs.json", prs);
    assert.match(go(bodyFile, "new.md"), /updated \(3 outside/);
    // #10 was merged after v1.0.0 and before the release candidate; a final release counts from the last final release.
    const expected = `${notes}\n**Contributors**\n${releaseLine(pr(10, "Old one", "abby", []))}\n${releaseLine(P14)}\n${releaseLine(P15)}`;
    assert.equal(readFileSync(join(dir, "new.md"), "utf8"), expected);
    // Running it on its own output changes nothing.
    assert.match(go(join(dir, "new.md"), "again.md"), /unchanged/);
    assert.equal(readFileSync(join(dir, "again.md"), "utf8"), expected);
    // The first tag has nothing before it and no outside pull request: nothing is added.
    assert.match(go(bodyFile, "first.md", "v1.0.0"), /unchanged/);
    assert.equal(readFileSync(join(dir, "first.md"), "utf8"), notes);
    // The release candidate itself counts from v1.0.0 to its own commit.
    assert.match(go(bodyFile, "rc.md", "v1.1.0-rc1"), /updated \(1 outside/);
    assert.throws(() => go(bodyFile, "x.md", "-bad"));
    assert.throws(() => go(bodyFile, "x.md", "v9.9.9"));
  });
});

// --- the credits workflow's own shell code, against local git repositories ---

/** The `run:` block of a step, as it is in the workflow file: by default "Commit changed credits" in credits.yml. */
const workflowRun = (file = "credits.yml", name = "Commit changed credits") => {
  const lines = readFileSync(join(import.meta.dirname, "../.github/workflows", file), "utf8").split(/\r?\n/);
  const step = lines.findIndex((l) => l.includes(`name: ${name}`));
  const at = lines.findIndex((l, i) => i > step && /^\s*run: \|\s*$/.test(l));
  assert.ok(step >= 0 && at > step, `run block not found in ${file}`);
  const indent = lines[at].search(/\S/);
  const body: string[] = [];
  for (const l of lines.slice(at + 1)) {
    if (l.trim() !== "" && l.search(/\S/) <= indent) break;
    body.push(l);
  }
  const cut = Math.min(...body.filter((l) => l.trim() !== "").map((l) => l.search(/\S/)));
  return body.map((l) => l.slice(cut)).join("\n") + "\n";
};

/**
 * The bash every test here starts. On Windows the bash found on PATH can be Git's bin\bash.exe, which starts
 * usr\bin\bash.exe with Git's own folders put first on PATH, ahead of the folders a test put first, such as its fake
 * git. usr\bin\bash.exe keeps PATH as it is given, so that one is used, whichever bash PATH finds.
 */
const BASH = (() => {
  if (process.platform !== "win32") return "bash";
  try {
    const bin = execFileSync("bash", ["-c", "cd /usr/bin && pwd -W"], { encoding: "utf8", env: cleanEnv(), stdio: ["ignore", "pipe", "ignore"] }).trim();
    if (existsSync(join(bin, "bash.exe"))) return join(bin, "bash.exe");
  } catch {
    // No Git Bash here: the tests that need one say so.
  }
  return "bash";
})();

/** Where git is for bash, or '' when there is no bash that can run git and node. */
const bashGit = (path: string) => {
  try {
    const out = execFileSync(BASH, ["-c", "node --version >/dev/null && command -v git"], { encoding: "utf8", env: { ...cleanEnv(), PATH: path }, stdio: ["ignore", "pipe", "ignore"] });
    return out.trim();
  } catch {
    return "";
  }
};

/** A folder with a gh that answers every call with the pull request runner() wrote down for that run. */
const RUN_GH = mkdtempSync(join(tmpdir(), "credits-gh-"));
writeFileSync(join(RUN_GH, "gh"), '#!/usr/bin/env bash\ncat "$RUNNER_TEMP/event.json"\n');
chmodSync(join(RUN_GH, "gh"), 0o755);
after(() => rmSync(RUN_GH, { recursive: true, force: true }));

const nodePath = () => `${RUN_GH}${delimiter}${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ""}`;

/** A bare "origin" with the real READMEs and script on main, in a fresh folder. */
const origin = (dir: string) => {
  const work = join(dir, "work");
  const bare = join(dir, "origin.git");
  mkdirSync(join(work, "scripts"), { recursive: true });
  cpSync(join(import.meta.dirname, "../scripts/credits.mjs"), join(work, "scripts/credits.mjs"));
  for (const file of Object.keys(READMES)) cpSync(join(import.meta.dirname, "..", file), join(work, file));
  const git = gitIn;
  git(work, "init", "-q", "-b", "main");
  git(work, "add", ".");
  git(work, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "start");
  git(dir, "clone", "-q", "--bare", work, bare);
  return { bare, git };
};

/** Clones origin at depth 1, like actions/checkout, and writes the merged pull request's event file. */
const runner = (dir: string, bare: string, git: (cwd: string, ...a: string[]) => string, n: number) => {
  const clone = join(dir, `run${n}`);
  git(dir, "clone", "-q", "--depth", "1", "--branch", "main", pathToFileURL(bare).href, clone);
  const temp = join(dir, `temp${n}`);
  mkdirSync(temp);
  const event = join(temp, "event.json");
  writeFileSync(event, JSON.stringify({ action: "closed", pull_request: api(n, `Change ${n}`, `person${n}`, ["bug"]) }));
  writeFileSync(join(temp, "run.sh"), workflowRun());
  return {
    clone,
    script: join(temp, "run.sh"),
    env: {
      ...cleanEnv(),
      GITHUB_EVENT_NAME: "push",
      GITHUB_EVENT_PATH: event,
      GITHUB_REPOSITORY: REPO,
      GITHUB_REPOSITORY_OWNER: OWNER,
      RUNNER_TEMP: temp,
      PR_NUMBER: String(n),
      CREDITS_RETRY_SECONDS: "0",
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "commit.gpgsign",
      GIT_CONFIG_VALUE_0: "false",
    } as Record<string, string>,
  };
};

/**
 * On Windows, the git that every git call of a run goes through first. taskkill /t follows Windows parents, and
 * Git Bash's chain from the run's bash breaks once a process between them has ended, so the run's processes are
 * written down here and stopTree ends them one by one. This git does not exec the next git, whose full path is in
 * $CREDITS_NEXT_GIT, but waits for it, so it is still the process that was written down. With that path it never
 * looks for the next git on PATH, so it never finds itself again, or a git that a bash put ahead of it. While it
 * waits, `$CREDITS_WINPIDS/<its Git Bash id>` holds its Windows process id and the Git Bash id of the git it started;
 * it removes the file once that git has ended. Once stopTree has put a file "stop" there, it starts no git any more:
 * it looks after it has written itself down, so stopTree finds what it wrote or it finds the stop.
 * Off Windows there is no /proc/<id>/winpid, and its own id stands in for it.
 */
const WINPID_GIT = [
  "#!/usr/bin/env bash",
  'entry="$CREDITS_WINPIDS/$$"',
  '{ read -r winpid < "/proc/$$/winpid"; } 2>/dev/null || winpid=$$',
  'echo "$winpid" > "$entry"',
  'if [ -e "$CREDITS_WINPIDS/stop" ]; then rm -f "$entry"; exit 1; fi',
  // Started in the background so its id can be written down; its input stays this git's own.
  '"$CREDITS_NEXT_GIT" "$@" 0<&0 &',
  'echo "$!" >> "$entry"',
  'wait "$!"',
  "status=$?",
  'rm -f "$entry"',
  'exit "$status"',
  "",
].join("\n");

/** Puts WINPID_GIT in a new folder in `parent`; a run that has its bin first on PATH writes its gits to the folder. */
const winpidGit = (parent: string) => {
  const winpids = mkdtempSync(join(parent, "winpids-"));
  const bin = join(winpids, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "git"), WINPID_GIT);
  chmodSync(join(bin, "git"), 0o755);
  return { winpids, bin };
};

/**
 * Runs a workflow script the way GitHub runs `shell: bash` steps. `wrap` puts WINPID_GIT first on PATH, which is
 * how it runs on Windows, with the git that PATH found before as the next git; the tests for stopTree's Windows
 * side also use it elsewhere.
 */
const start = (r: { clone: string; script: string }, env: Record<string, string>, wrap = process.platform === "win32") => {
  let winpids: string | undefined;
  if (wrap) {
    const next = bashGit(env.PATH ?? "");
    assert.ok(next, "no git for WINPID_GIT to start");
    const wrapper = winpidGit(dirname(r.script));
    winpids = wrapper.winpids;
    env = { ...env, PATH: `${wrapper.bin}${delimiter}${env.PATH ?? ""}`, CREDITS_WINPIDS: winpids, CREDITS_NEXT_GIT: next };
  }
  // Off Windows the run gets a process group of its own, so stopTree can end
  // everything it started, not only bash.
  const child = spawn(BASH, ["--noprofile", "--norc", "-eo", "pipefail", r.script], {
    cwd: r.clone,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  let out = "";
  let closed = false;
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  const done = new Promise<{ code: number | null; out: string }>((resolve) =>
    child.on("close", (code) => {
      closed = true;
      resolve({ code, out });
    }),
  );
  return { child, done, output: () => out, script: r.script, winpids, env, closed: () => closed };
};

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Removes a test's folder. On Windows a process that is still closing can hold a file in it for a moment; a folder
 * that can't be removed is only noted, so it never hides why the test failed, or that a run's processes did not end.
 */
const removeDir = (t: { diagnostic: (message: string) => void }, dir: string) => {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  } catch (error) {
    t.diagnostic(`could not remove ${dir}: ${(error as Error).message}`);
  }
};

/** Ends a process and every process under it, as far as the system can tell: a process group off Windows. */
const killTree = (pid: number) => {
  try {
    if (process.platform === "win32") execFileSync("taskkill", ["/pid", String(pid), "/t", "/f"], { stdio: "ignore" });
    else process.kill(-pid, "SIGKILL");
  } catch {
    // It ended on its own in the meantime.
  }
};

/**
 * What Git Bash (or Linux) knows of each process id it is given: one line of id, Windows id, parent id and command
 * line, with tabs between them. An id it has no process for gets no line.
 */
const PROC_LOOK = [
  'for p in "$@"; do',
  '  [ -r "/proc/$p/cmdline" ] || continue',
  '  { read -r w < "/proc/$p/winpid"; } 2>/dev/null || w=$p',
  '  if [ -r "/proc/$p/ppid" ]; then read -r pp < "/proc/$p/ppid"',
  '  else s=$(< "/proc/$p/stat"); s=${s##*) }; s=${s#* }; pp=${s%% *}; fi',
  "  mapfile -d '' -t args < \"/proc/$p/cmdline\"",
  '  printf "%s\\t%s\\t%s\\t%s\\n" "$p" "$w" "$pp" "${args[*]}"',
  "done",
  "",
].join("\n");

type Proc = { winpid: number; ppid: number; cmdline: string };

/** Why a check that needs /proc is skipped here: macOS has none, so lookUp finds no process. Git Bash always has one. */
const noProc = process.platform !== "win32" && !existsSync("/proc") ? "no /proc here, which stopTree looks up a written git in" : "";

/** The processes there are for `ids`, or undefined when they could not be looked up. */
const lookUp = (ids: number[], env: Record<string, string>) => {
  const found = new Map<number, Proc>();
  if (ids.length === 0) return found;
  let text = "";
  try {
    text = execFileSync(BASH, ["--noprofile", "--norc", "-c", PROC_LOOK, "look", ...ids.map(String)], {
      encoding: "utf8",
      env,
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return undefined;
  }
  for (const line of text.split("\n")) {
    const [p, w, pp, ...cmd] = line.split("\t");
    if (!/^\d+$/.test(p ?? "") || !/^\d+$/.test(w ?? "") || !/^\d+$/.test(pp ?? "")) continue;
    found.set(Number(p), { winpid: Number(w), ppid: Number(pp), cmdline: cmd.join("\t").replaceAll("\\", "/") });
  }
  return found;
};

/**
 * Ends the gits that WINPID_GIT wrote down in `winpids` and that are still this run's own, each with its tree, and
 * gives back the Windows ids of those that are still running afterwards. A written id counts as this run's only when
 * Git Bash has a process for it now whose Windows id is the one written and whose command line runs this run's
 * WINPID_GIT, whose folder name is made new for each run; the git it started counts only while Git Bash has it as
 * that process's child. A name alone proves nothing: whoever runs the tests may be running git, node and bash too.
 * Anything that can't be told for sure is left alone. It looks again until nothing is left or, for two seconds, nothing
 * new came: a git can be written down, or start the next one, between two looks. `kill` is how a tree is ended, and
 * `endBash` ends the run's own bash. A git, and that bash above it, waits a second for what the git started to be told
 * and ended first.
 */
const stopWritten = async (winpids: string, env: Record<string, string>, kill: (pid: number) => void, endBash: () => void) => {
  const mark = `/${basename(winpids)}/bin/git`;
  const written = () => {
    const entries: { id: number; winpid: number; child?: number }[] = [];
    let names: string[] = [];
    try {
      names = readdirSync(winpids).filter((name) => /^\d+$/.test(name));
    } catch {
      return [];
    }
    for (const name of names) {
      let lines: string[] = [];
      try {
        lines = readFileSync(join(winpids, name), "utf8").split("\n");
      } catch {
        continue; // It ended and removed its file in the meantime.
      }
      const winpid = Number(lines[0]);
      const child = Number(lines[1]);
      if (!Number.isSafeInteger(winpid) || winpid <= 0) continue;
      entries.push({ id: Number(name), winpid, child: Number.isSafeInteger(child) && child > 0 ? child : undefined });
    }
    return entries;
  };
  /** This run's own gits now; `waits` is one whose child is still running or not written down yet. */
  const ours = () => {
    const entries = written();
    const now = lookUp(entries.flatMap((e) => (e.child === undefined ? [e.id] : [e.id, e.child])), env);
    if (!now) return undefined;
    const targets: { winpid: number; what: string; waits: boolean }[] = [];
    for (const e of entries) {
      const self = now.get(e.id);
      if (!self || self.winpid !== e.winpid || !self.cmdline.includes(mark)) continue;
      const found = e.child === undefined ? undefined : now.get(e.child);
      const child = found?.ppid === e.id ? found : undefined;
      if (child) targets.push({ winpid: child.winpid, what: child.cmdline, waits: false });
      targets.push({ winpid: self.winpid, what: self.cmdline, waits: e.child === undefined || child !== undefined });
    }
    return targets;
  };
  const killed = new Set<number>();
  let bashEnded = false;
  for (let look = 0, same = 0; ; look++, same++) {
    const targets = ours();
    for (const { winpid, waits } of targets ?? []) {
      // Its child first: once this git has ended, nothing ties that one to this run any more.
      if (killed.has(winpid) || (waits && look < 5)) continue;
      killed.add(winpid);
      kill(winpid);
      same = 0;
    }
    if (!bashEnded && (look >= 5 || (targets && !targets.some((target) => target.waits)))) {
      bashEnded = true;
      endBash();
    }
    if (targets?.length === 0) return [];
    if (same >= 10) return targets?.map((target) => `${target.winpid} (${target.what})`) ?? [`what is written down in ${winpids}, which could not be looked up`];
    await pause(200);
  }
};

/** The process ids of every bash on Windows whose command line has $env:CREDITS_SCRIPT. */
const FORKS =
  "Get-CimInstance Win32_Process -Filter 'Name=''bash.exe''' | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($env:CREDITS_SCRIPT) } | ForEach-Object { $_.ProcessId }";

/**
 * Ends every bash on Windows whose command line has `script`, and gives back those still running. A subshell is a fork
 * of the run's bash with that same command line, and `script` is in a folder made new for each test, so nothing else
 * has it. taskkill /t misses a fork made while it was ending bash; that fork can be left half made, unknown to Git Bash,
 * holding the run's pipes for good. A look that does not answer within `timeout` ms is given up, and said so, as
 * PowerShell or WMI can hang.
 */
const stopForks = async (script: string, kill: (pid: number) => void, { query = FORKS, timeout = 30_000 } = {}) => {
  for (let look = 0; ; look++) {
    let forks: number[];
    try {
      const found = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", query], {
        encoding: "utf8",
        env: { ...process.env, CREDITS_SCRIPT: script },
        timeout,
      });
      forks = found.split(/\s+/).filter(Boolean).map(Number);
    } catch (error) {
      return [`the forks of bash ${script}, which could not be looked up: ${(error as Error).message}`];
    }
    if (forks.length === 0) return [];
    if (look >= 10) return forks.map((pid) => `${pid} (bash ${script})`);
    for (const pid of forks) kill(pid);
    await pause(200);
  }
};

/**
 * Ends a run that has not ended and every process under it: killing bash alone leaves its git and the processes git
 * started. A run that has ended, with every pipe of it closed, is left alone, so no id it wrote down is used once it
 * may be another process's. On Windows each git the run wrote down that is still its own is ended with its tree too,
 * also after bash itself has ended, and then every fork of that bash. Gives back what is still running afterwards, as
 * far as it can tell.
 */
const stopTree = async (
  run: { child: ReturnType<typeof spawn>; closed: () => boolean; script?: string; winpids?: string; env: Record<string, string> },
  kill: (pid: number) => void = killTree,
) => {
  if (run.closed()) return [];
  const { child, script, winpids } = run;
  const endBash = () => {
    if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) kill(child.pid);
  };
  let left: string[] = [];
  if (winpids === undefined) endBash();
  else {
    writeFileSync(join(winpids, "stop"), "");
    left = await stopWritten(winpids, run.env, kill, endBash);
  }
  if (process.platform === "win32" && script !== undefined) left.push(...(await stopForks(script, kill)));
  return left;
};

/**
 * Tells when a run counts as hung. It is asked again and again with what shows how far the run got, and answers why the
 * run is to be stopped: that stayed the same for `idle` ms, or `total` ms went by in all. A slow computer needs
 * minutes for what takes seconds elsewhere, so only a run that gets no further is hung. '' while it may go on.
 */
const limits = ({ idle = 60_000, total = 300_000 } = {}, now = Date.now) => {
  const started = now();
  let moved = started;
  let last = "";
  return (progress: string) => {
    const at = now();
    if (progress !== last) [last, moved] = [progress, at];
    return at - moved >= idle ? `got no further for ${idle / 1000} s` : at - started >= total ? `did not end within ${total / 1000} s` : "";
  };
};

/**
 * Runs a workflow script and waits for it, as long as it gets on (see limits): what it prints shows how far it got. A run
 * that does not, as when git hangs, is ended with every process under it, and the test fails with what the run printed
 * so far. A test whose run is made to hang gives `hangs`: once `since` says it does, it has `ms` left. `started` gets
 * the run's process; `wrap` and `kill` are passed on to start and stopTree.
 */
const runBounded = async (
  r: { clone: string; script: string },
  env: Record<string, string>,
  { hangs, started, wrap, kill }: { hangs?: { ms: number; since: () => boolean }; started?: (child: ReturnType<typeof spawn>) => void; wrap?: boolean; kill?: (pid: number) => void } = {},
) => {
  const run = start(r, env, wrap);
  started?.(run.child);
  const late = limits();
  let hung: number | undefined;
  for (;;) {
    const result = await Promise.race([run.done, pause(50).then(() => null)]);
    if (result) return result;
    if (hangs && hung === undefined && hangs.since()) hung = Date.now();
    const why = hangs && hung !== undefined && Date.now() - hung >= hangs.ms ? `did not end within ${hangs.ms / 1000} s` : late(run.output());
    if (!why) continue;
    const left = await stopTree(run, kill);
    for (let i = 0; i < 100 && !run.closed(); i++) await pause(100);
    const ended = run.closed();
    if (!ended) {
      // Its pipes would keep this test process open until whatever still holds them ends.
      run.child.stdout?.destroy();
      run.child.stderr?.destroy();
      run.child.unref();
    }
    const still = left.length > 0 ? `; still running: ${left.join(", ")}` : "";
    assert.fail(`the run ${why}${ended ? "" : ", nor did it end once it was stopped"}${still}:\n${run.output()}`);
  }
};

/**
 * What a push waits in: it ends once the test lets this run through (go.<id>),
 * the test gives up (stop), or the test process is gone. It is one node
 * process that checks a few times a second, not a sleep process every 10 ms.
 */
const GATE_WAIT = [
  'import { existsSync, rmSync } from "node:fs";',
  'import { join } from "node:path";',
  "const [gate, id, testPid] = process.argv.slice(2);",
  "const alive = (pid) => {",
  "  try {",
  "    process.kill(pid, 0);",
  "    return true;",
  "  } catch (e) {",
  '    return e.code === "EPERM";',
  "  }",
  "};",
  "const look = () => {",
  '  if (existsSync(join(gate, "stop")) || !alive(Number(testPid))) process.exit(1);',
  "  const go = join(gate, `go.${id}`);",
  "  if (!existsSync(go)) return setTimeout(look, 10);",
  "  rmSync(go);",
  "  process.exit(0);",
  "};",
  "look();",
  "",
].join("\n");

test("six credits runs that start from the same main all get into the READMEs", async (t) => {
  const path = nodePath();
  const realGit = bashGit(path);
  if (!realGit) {
    t.skip("no bash here");
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "credits-wf-"));
  const runs: ReturnType<typeof start>[] = [];
  let passed = false;
  try {
    const { bare, git } = origin(dir);
    const numbers = [0, 1, 2, 3, 4, 5].map((i) => NEW + i);
    // Every run clones main before any of them pushes, so all six overlap.
    const setups = numbers.map((n) => runner(dir, bare, git, n));
    // Each push waits at a gate. A round starts once every run still going is
    // at the gate, and lets the pushes through one at a time, always in the
    // same order: only the first of a round can win, so the last run is turned
    // away five times before it gets in.
    const gate = join(dir, "gate");
    const bin = join(dir, "bin");
    mkdirSync(gate);
    mkdirSync(bin);
    writeFileSync(join(dir, "gate-wait.mjs"), GATE_WAIT);
    writeFileSync(
      join(bin, "git"),
      [
        "#!/usr/bin/env bash",
        // Once the test has given up, every git call fails, so the run ends soon.
        '[ ! -e "$CREDITS_GATE/stop" ] || exit 1',
        'if [ "$1" = push ]; then',
        '  : > "$CREDITS_GATE/wait.$RUN_ID"',
        '  node "$CREDITS_GATE_WAIT" "$CREDITS_GATE" "$RUN_ID" "$CREDITS_TEST_PID" || exit 1',
        '  status=0; "$REAL_GIT" "$@" || status=$?',
        '  : > "$CREDITS_GATE/done.$RUN_ID"',
        '  exit "$status"',
        "fi",
        'exec "$REAL_GIT" "$@"',
        "",
      ].join("\n"),
    );
    chmodSync(join(bin, "git"), 0o755);
    const exited = new Set<number>();
    const results = new Map<number, { code: number | null; out: string }>();
    setups.forEach((r, i) => {
      const run = start(r, {
        ...r.env,
        PATH: `${bin}${delimiter}${path}`,
        REAL_GIT: realGit,
        CREDITS_GATE: gate,
        CREDITS_GATE_WAIT: join(dir, "gate-wait.mjs"),
        CREDITS_TEST_PID: String(process.pid),
        RUN_ID: String(numbers[i]),
      });
      runs.push(run);
      run.done.then((res) => {
        results.set(numbers[i], res);
        exited.add(numbers[i]);
      });
    });
    const waiting = (n: number) => existsSync(join(gate, `wait.${n}`));
    let rounds = 0;
    let pushes = 0;
    const late = limits();
    const inTime = (what: string) => {
      const why = late([rounds, pushes, exited.size, ...runs.map((run) => run.output().length)].join());
      assert.ok(!why, `the runs ${why}, ${what}: ${JSON.stringify([...results])}\n${runs.map((run) => run.output()).join("\n")}`);
    };
    while (exited.size < numbers.length) {
      inTime("waiting for the runs to reach the gate");
      const going = numbers.filter((n) => !exited.has(n));
      if (!going.every((n) => waiting(n) || exited.has(n))) {
        await pause(10);
        continue;
      }
      rounds++;
      for (const n of going.filter(waiting)) {
        rmSync(join(gate, `wait.${n}`));
        writeFileSync(join(gate, `go.${n}`), "");
        while (!existsSync(join(gate, `done.${n}`)) && !exited.has(n)) {
          inTime(`waiting for the push of #${n}`);
          await pause(5);
        }
        rmSync(join(gate, `done.${n}`), { force: true });
        pushes++;
      }
      // Let the turned-away runs reach the gate again, or finish.
      await pause(20);
    }
    for (const n of numbers) assert.equal(results.get(n)?.code, 0, `#${n}: ${results.get(n)?.out}`);
    assert.ok(rounds >= numbers.length, `only ${rounds} rounds`);
    assert.match(results.get(numbers[5])!.out, /rejected/);
    for (const file of Object.keys(READMES)) {
      const text = git(dir, "--git-dir", bare, "show", `main:${file}`);
      for (const n of numbers) assert.equal(text.split(`(${url(n)})`).length, 2, `${file} lists #${n} once`);
      assert.equal(text.split(READMES[file as keyof typeof READMES].lead).length, 2, file);
    }
    passed = true;
  } finally {
    // The stop file ends every push still at the gate and every git call after
    // it; stopTree ends what is left, such as a push that hangs. Waiting for
    // the runs is bounded too, so a failure shows its reason instead of hanging.
    if (existsSync(join(dir, "gate"))) writeFileSync(join(dir, "gate", "stop"), "");
    const left: string[] = [];
    for (const r of runs) left.push(...(await stopTree(r)));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<boolean>((resolve) => (timer = setTimeout(resolve, 10_000, false)));
    const closed = await Promise.race([Promise.all(runs.map((r) => r.done)).then(() => true), late]);
    clearTimeout(timer);
    for (const r of runs.filter((r) => !r.closed())) {
      // Its pipes would keep this test process open until whatever still holds them ends.
      r.child.stdout?.destroy();
      r.child.stderr?.destroy();
      r.child.unref();
    }
    removeDir(t, dir);
    if (left.length > 0) t.diagnostic(`still running once the runs were stopped: ${left.join(", ")}`);
    if (passed) assert.ok(closed && left.length === 0, `a run's processes did not end${left.length > 0 ? `: ${left.join(", ")}` : ""}`);
  }
});

test("the credits run fails with an error when every push is refused", async (t) => {
  const path = nodePath();
  if (!bashGit(path)) {
    t.skip("no bash here");
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "credits-wf-"));
  try {
    const { bare, git } = origin(dir);
    writeFileSync(join(bare, "hooks/pre-receive"), "#!/bin/sh\necho refused >&2\nexit 1\n");
    chmodSync(join(bare, "hooks/pre-receive"), 0o755);
    const r = runner(dir, bare, git, NEW);
    const { code, out } = await runBounded(r, { ...r.env, PATH: path });
    assert.equal(code, 1, out);
    assert.match(out, /::error::could not push the credits after \d+ tries/);
    for (const file of Object.keys(READMES)) assert.ok(!git(dir, "--git-dir", bare, "show", `main:${file}`).includes(`(${url(NEW)})`));
  } finally {
    removeDir(t, dir);
  }
});

/** A git for runs to find first on PATH: it fails some calls (as set in the run's environment) and passes the rest on. */
const flakyGit = (bin: string) => {
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(bin, "git"),
    [
      "#!/usr/bin/env bash",
      // FLAKY_<COMMAND> is how many of its calls fail ("all" for every one); CREDITS_FLAKY keeps the counts.
      'name=$(printf "%s" "$1" | tr a-z A-Z)',
      'var="FLAKY_$name"; fails=${!var:-0}',
      'count="$CREDITS_FLAKY/$1"; n=$(( $(cat "$count" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$count"',
      'if [ "$fails" = all ] || [ "$n" -le "$fails" ]; then echo "flaky git: $1 failed (call $n)" >&2; exit 1; fi',
      'exec "$REAL_GIT" "$@"',
      "",
    ].join("\n"),
  );
  chmodSync(join(bin, "git"), 0o755);
};

test("a credits run gets in although a push and the fetch after it fail once", async (t) => {
  const path = nodePath();
  const realGit = bashGit(path);
  if (!realGit) {
    t.skip("no bash here");
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "credits-wf-"));
  try {
    const { bare, git } = origin(dir);
    flakyGit(join(dir, "bin"));
    mkdirSync(join(dir, "flaky"));
    const r = runner(dir, bare, git, NEW);
    const env = { ...r.env, PATH: `${join(dir, "bin")}${delimiter}${path}`, REAL_GIT: realGit, CREDITS_FLAKY: join(dir, "flaky") };
    // GitHub turns the push away, then is down for a moment when the run fetches the new main.
    const { code, out } = await runBounded(r, { ...env, FLAKY_PUSH: "1", FLAKY_FETCH: "1" });
    assert.equal(code, 0, out);
    assert.match(out, /flaky git: fetch failed/);
    for (const file of Object.keys(READMES)) assert.equal(git(dir, "--git-dir", bare, "show", `main:${file}`).split(`(${url(NEW)})`).length, 2, file);
  } finally {
    removeDir(t, dir);
  }
});

test("a credits run whose fetch keeps failing stops after its tries with an error", async (t) => {
  const path = nodePath();
  const realGit = bashGit(path);
  if (!realGit) {
    t.skip("no bash here");
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "credits-wf-"));
  try {
    const { bare, git } = origin(dir);
    flakyGit(join(dir, "bin"));
    mkdirSync(join(dir, "flaky"));
    const r = runner(dir, bare, git, NEW);
    const env = { ...r.env, PATH: `${join(dir, "bin")}${delimiter}${path}`, REAL_GIT: realGit, CREDITS_FLAKY: join(dir, "flaky") };
    const { code, out } = await runBounded(r, { ...env, FLAKY_PUSH: "all", FLAKY_FETCH: "all" });
    assert.equal(code, 1, out);
    assert.match(out, /::error::could not push the credits after 10 tries/);
    assert.equal(readFileSync(join(dir, "flaky", "fetch"), "utf8").trim(), "9"); // Once after each try but the last.
    for (const file of Object.keys(READMES)) assert.ok(!git(dir, "--git-dir", bare, "show", `main:${file}`).includes(`(${url(NEW)})`));
  } finally {
    removeDir(t, dir);
  }
});

test("a credits run whose git hangs ends the test with the reason and leaves no process", async (t) => {
  const path = nodePath();
  const realGit = bashGit(path);
  if (!realGit) {
    t.skip("no bash here");
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "credits-wf-"));
  try {
    const { bare, git } = origin(dir);
    const bin = join(dir, "bin");
    mkdirSync(bin);
    // A push to a remote that never answers: the process that waits writes its id and then waits for good.
    writeFileSync(
      join(bin, "git"),
      ['#!/usr/bin/env bash', 'if [ "$1" = push ]; then cat "/proc/$$/winpid" > "$HANG_PID" 2>/dev/null || echo $$ > "$HANG_PID"; exec node -e "setInterval(() => {}, 1000)"; fi', 'exec "$REAL_GIT" "$@"', ""].join("\n"),
    );
    chmodSync(join(bin, "git"), 0o755);
    const r = runner(dir, bare, git, NEW);
    const env = { ...r.env, PATH: `${bin}${delimiter}${path}`, REAL_GIT: realGit, HANG_PID: join(dir, "hang.pid") };
    let child: ReturnType<typeof spawn> | undefined;
    // The 3 s count from the push on, however long the run took to get there. The file is there before its line is.
    const since = () => existsSync(env.HANG_PID) && /^\d+\s*\n/.test(readFileSync(env.HANG_PID, "utf8"));
    await assert.rejects(runBounded(r, env, { hangs: { ms: 3000, since }, started: (c) => (child = c) }), /the run did not end within 3 s:\n/);
    assert.ok(child && (child.exitCode !== null || child.signalCode !== null), "bash is still running");
    // On Windows the push wrote its Windows process id, which is what Node can look up.
    const hung = Number(readFileSync(join(dir, "hang.pid"), "utf8"));
    const alive = (pid: number) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    for (let i = 0; i < 50 && alive(hung); i++) await pause(100);
    assert.ok(!alive(hung), "the waiting push is still running");
  } finally {
    removeDir(t, dir);
  }
});

test("a run counts as hung only once it got no further for a while, or took too long in all", () => {
  let now = 0;
  const late = limits({ idle: 60_000, total: 300_000 }, () => now);
  // Slow, but every 50 s it is further on.
  for (; now < 250_000; now += 50_000) assert.equal(late(`try ${now}`), "");
  assert.equal(late("last try"), "");
  now += 49_999;
  assert.equal(late("still going"), "");
  now += 1;
  assert.equal(late("still going, on and on"), "did not end within 300 s");
  const stuck = limits({ idle: 60_000, total: 300_000 }, () => now);
  assert.equal(stuck("push"), "");
  now += 60_000;
  assert.equal(stuck("push"), "got no further for 60 s");
});

test("a git that a run starts while it is being stopped does not run", async (t) => {
  const path = nodePath();
  if (!bashGit(path)) {
    t.skip("no bash here");
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "credits-stop-"));
  try {
    const bin = join(dir, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "git"), '#!/usr/bin/env bash\n: > "$GIT_RAN"\n');
    chmodSync(join(bin, "git"), 0o755);
    // Its git comes only once the run is being stopped, from a process that is not ended with the bash that is. It gives
    // up after a minute or so without a push, should the stop never come.
    const gate = 'for i in {1..600}; do [ -e "$CREDITS_WINPIDS/stop" ] && exec git push; sleep 0.1; done';
    writeFileSync(join(dir, "run.sh"), `(echo ready; ${gate}) &\nwait\n`);
    const run = start({ clone: dir, script: join(dir, "run.sh") }, { ...cleanEnv(), PATH: `${bin}${delimiter}${path}`, GIT_RAN: join(dir, "ran") }, true);
    const late = limits();
    while (!run.output().includes("ready") && !late("")) await pause(20);
    // Without its script stopTree leaves the subshell running, so only the stop file can keep its git from running.
    assert.deepEqual(await stopTree({ ...run, script: undefined }, (pid) => void process.kill(pid, "SIGKILL")), []);
    for (let i = 0; i < 600 && !run.closed(); i++) await pause(100);
    assert.ok(run.closed(), "what the run started did not end");
    assert.ok(!existsSync(join(dir, "ran")), "a git ran after the run was stopped");
  } finally {
    removeDir(t, dir);
  }
});

test("stopTree on Windows ends a fork of the run's bash that taskkill /t missed", async (t) => {
  const path = nodePath();
  if (process.platform !== "win32" || !bashGit(path)) {
    t.skip(process.platform !== "win32" ? "only Windows has taskkill, which can miss a fork" : "no bash here");
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "credits-stop-"));
  try {
    // A subshell that stays, holding the run's pipes; it ends by itself should the test fail.
    writeFileSync(join(dir, "run.sh"), "(echo forked; end=$((SECONDS + 30)); while [ $SECONDS -lt $end ]; do :; done)\n:\n");
    const run = start({ clone: dir, script: join(dir, "run.sh") }, { ...cleanEnv(), PATH: path });
    const late = limits();
    while (!run.output().includes("forked") && !late("")) await pause(20);
    // As when taskkill /t ends bash while it forks: only the bash it saw is ended.
    const onlyThat = (pid: number) => void execFileSync("taskkill", ["/pid", String(pid), "/f"], { stdio: "ignore" });
    assert.deepEqual(await stopTree(run, onlyThat), []);
    for (let i = 0; i < 100 && !run.closed(); i++) await pause(100);
    assert.ok(run.closed(), "a fork of the run's bash did not end");
  } finally {
    removeDir(t, dir);
  }
});

test("a look for forks that does not come back is given up, with the reason", async (t) => {
  if (process.platform !== "win32") {
    t.skip("only Windows looks for forks, with PowerShell");
    return;
  }
  // As when PowerShell or WMI hangs: the look itself never answers.
  const left = await stopForks("no-such-script", () => {}, { query: "Start-Sleep 60", timeout: 2000 });
  assert.equal(left.length, 1, left.join(", "));
  assert.match(left[0]!, /could not be looked up: .*ETIMEDOUT/);
});

/**
 * Starts, through the WINPID_GIT in `bin`, a git that waits for good: a node process that writes its own process id
 * (the Windows one on Windows) to `<ids>/<name>`. Gives back the bash of WINPID_GIT and how to read what it wrote.
 */
const holdVia = async (bin: string, winpids: string, ids: string, name: string, path: string) => {
  const next = join(ids, "next");
  mkdirSync(next, { recursive: true });
  writeFileSync(
    join(next, "git"),
    ['#!/usr/bin/env bash', 'exec node -e "require(\'node:fs\').writeFileSync(process.argv[1], String(process.pid)); setInterval(() => {}, 1000)" "$HOLD_PID"', ""].join("\n"),
  );
  chmodSync(join(next, "git"), 0o755);
  // With forward slashes, as when bash finds it on PATH.
  const child = spawn(BASH, ["--noprofile", "--norc", join(bin, "git").replaceAll("\\", "/"), "push"], {
    env: { ...cleanEnv(), PATH: path, CREDITS_WINPIDS: winpids, CREDITS_NEXT_GIT: join(next, "git").replaceAll("\\", "/"), HOLD_PID: join(ids, name) },
    stdio: "ignore",
  });
  const closed = new Promise((resolve) => child.on("close", resolve));
  const entry = () => join(winpids, readdirSync(winpids).find((n) => /^\d+$/.test(n) && readFileSync(join(winpids, n), "utf8").split("\n")[0] === String(child.pid)) ?? "none");
  for (let i = 0; i < 100 && !(existsSync(join(ids, name)) && existsSync(entry()) && readFileSync(entry(), "utf8").split("\n").length > 2); i++) await pause(100);
  assert.ok(existsSync(join(ids, name)), `the git held through ${bin} did not start`);
  return { child, closed, entry: entry(), node: Number(readFileSync(join(ids, name), "utf8")) };
};

/** Ends what holdVia started, and anything else the test started, and waits a moment for it. */
const endHeld = async (pids: number[], closing: Promise<unknown>[]) => {
  for (const pid of pids) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // It has ended already.
    }
  }
  await Promise.race([Promise.all(closing), pause(10_000)]);
};

test("a run that ended is not stopped again, so no process id it wrote down is used", async (t) => {
  const path = nodePath();
  if (!bashGit(path)) {
    t.skip("no bash here");
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "credits-stop-"));
  const kills: number[] = [];
  const kill = (pid: number) => void kills.push(pid);
  const pids: number[] = [];
  const closing: Promise<unknown>[] = [];
  try {
    writeFileSync(join(dir, "run.sh"), "git --version\n");
    const r = { clone: dir, script: join(dir, "run.sh") };
    const env = { ...cleanEnv(), PATH: path };
    // A run that goes through WINPID_GIT, as on Windows, and ends as it should.
    const { code, out } = await runBounded(r, env, { wrap: true, kill });
    assert.equal(code, 0, out);
    assert.match(out, /git version/);
    assert.deepEqual(kills, [], "stopTree ended a process after the run had ended");
    if (noProc) {
      t.skip(noProc);
      return;
    }
    // Even with a written git that is still running and looks like this run's own, an ended run is left alone.
    const run = start(r, env, true);
    await run.done;
    const held = await holdVia(join(run.winpids!, "bin"), run.winpids!, dir, "held", path);
    pids.push(held.node, held.child.pid!);
    closing.push(held.closed);
    assert.deepEqual(await stopTree(run, kill), []);
    assert.deepEqual(kills, [], "stopTree ended a process after the run had ended");
    // The same run had it not ended: the held git and its child are this run's own, so they would be ended.
    const left = await stopTree({ ...run, closed: () => false }, kill);
    assert.deepEqual(kills, [held.node, held.child.pid]);
    assert.equal(left.length, 2, "what the kill that does nothing left running is reported");
  } finally {
    await endHeld(pids, closing);
    removeDir(t, dir);
  }
});

test("stopTree on Windows ends a written process id only while it is still this run's own git", async (t) => {
  const path = nodePath();
  if (!bashGit(path) || noProc) {
    t.skip(noProc || "no bash here");
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "credits-stop-"));
  const kills: number[] = [];
  const kill = (pid: number) => void kills.push(pid);
  const pids: number[] = [];
  const closing: Promise<unknown>[] = [];
  try {
    const mine = winpidGit(dir);
    const other = winpidGit(dir);
    const ours = await holdVia(mine.bin, mine.winpids, dir, "ours", path);
    // This run's git, but its written child is now another process.
    const moved = await holdVia(mine.bin, mine.winpids, dir, "moved", path);
    // Another run's git, written down as if it were this run's: its folder name tells them apart.
    const theirs = await holdVia(other.bin, other.winpids, dir, "theirs", path);
    // A process that never went through WINPID_GIT, written down under its id.
    const stranger = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    const strangerClosed = new Promise((resolve) => stranger.on("close", resolve));
    for (const held of [ours, moved, theirs]) {
      pids.push(held.node, held.child.pid!);
      closing.push(held.closed);
    }
    pids.push(stranger.pid!);
    closing.push(strangerClosed);
    const [movedId] = readFileSync(moved.entry, "utf8").split("\n");
    writeFileSync(moved.entry, `${movedId}\n${stranger.pid}\n`);
    const theirsLines = readFileSync(theirs.entry, "utf8");
    writeFileSync(join(mine.winpids, basename(theirs.entry)), theirsLines);
    writeFileSync(join(mine.winpids, String(stranger.pid)), `${stranger.pid}\n`);
    const run = { child: ours.child, closed: () => false, winpids: mine.winpids, env: { ...cleanEnv(), PATH: path } };
    // stopTree ends the run's bash first; here that is a git of this run, which is ended anyway.
    const left = await stopTree(run, kill);
    assert.deepEqual([...new Set(kills)].sort(), [ours.node, ours.child.pid!, moved.child.pid!].sort());
    assert.ok(kills.lastIndexOf(ours.node) < kills.lastIndexOf(ours.child.pid!), "a git is ended before the git it started");
    for (const pid of [stranger.pid, moved.node, theirs.node, theirs.child.pid]) assert.ok(!kills.includes(pid!), `${pid} is not this run's`);
    // The kill here does nothing, so this run's processes are still running, and are reported.
    assert.deepEqual(left.map((line) => Number(line.split(" ")[0])).sort(), [ours.node, ours.child.pid!, moved.child.pid!].sort());
  } finally {
    await endHeld(pids, closing);
    removeDir(t, dir);
  }
});

test("a run's fake git is called through WINPID_GIT although PATH finds Git's bin\\bash.exe first", async (t) => {
  // <Git>\bin\bash.exe puts Git's own folders first on PATH; BASH is <Git>\usr\bin\bash.exe.
  const front = process.platform === "win32" && BASH !== "bash" ? join(dirname(BASH), "..", "..", "bin", "bash.exe") : "";
  if (!front || !existsSync(front)) {
    t.skip(process.platform === "win32" ? "no Git bin\\bash.exe here" : "only Git for Windows has a bin\\bash.exe that puts its own folders first on PATH");
    return;
  }
  const long = mkdtempSync(join(tmpdir(), "credits-front-"));
  // The run works in the folder by its 8.3 short name, as TEMP is on GitHub's runners, where the volume has them.
  let dir = long;
  try {
    dir = execFileSync(`for %I in ("${long}") do @echo %~sI`, { encoding: "utf8", shell: true }).trim() || long;
  } catch {
    // Checked below.
  }
  if (dir === long) t.diagnostic(`no 8.3 short name for ${long}`);
  try {
    const bin = join(dir, "bin");
    mkdirSync(bin);
    // It tells how many gits WINPID_GIT has written down while it runs: 1 when it was started through it.
    writeFileSync(join(bin, "git"), ["#!/usr/bin/env bash", 'shopt -s nullglob; cd "$CREDITS_WINPIDS" && set -- [0-9]*', 'echo "fake git, $# written"', ""].join("\n"));
    chmodSync(join(bin, "git"), 0o755);
    writeFileSync(join(dir, "run.sh"), "git --version\n");
    const env = { ...cleanEnv(), PATH: `${bin}${delimiter}${dirname(front)}${delimiter}${nodePath()}` };
    const { code, out } = await runBounded({ clone: dir, script: join(dir, "run.sh") }, env, { wrap: true });
    assert.equal(code, 0, out);
    assert.match(out, /^fake git, 1 written$/m);
  } finally {
    removeDir(t, long);
  }
});

test("a test folder that cannot be removed is noted, not thrown over the test's own result", () => {
  const notes: string[] = [];
  // A name with a NUL in it, which rmSync always refuses.
  removeDir({ diagnostic: (message: string) => notes.push(message) }, join(tmpdir(), "credits-\0-gone"));
  assert.equal(notes.length, 1);
  assert.match(notes[0], /^could not remove /);
});

test("the tests' git and runs never reach the repository a hook runs them in, or a global config", async (t) => {
  const path = nodePath();
  if (!bashGit(path)) {
    t.skip("no bash here");
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "credits-env-"));
  const names = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_CONFIG_GLOBAL"];
  const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  const restore = () => {
    for (const name of names) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  };
  try {
    // A throwaway repository stands in for the real one that a pre-commit hook runs `npm test` in.
    const real = join(dir, "real");
    mkdirSync(real);
    gitIn(real, "init", "-q", "-b", "main");
    writeFileSync(join(real, "file.txt"), "real\n");
    gitIn(real, "add", ".");
    gitIn(real, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "real");
    const head = gitIn(real, "rev-parse", "HEAD");
    const index = readFileSync(join(real, ".git", "index"));
    // A global config whose hooks would leave a mark.
    const hooks = join(dir, "hooks");
    const mark = join(dir, "hook-ran");
    mkdirSync(hooks);
    for (const name of ["pre-commit", "post-commit", "pre-push", "post-checkout"]) {
      writeFileSync(join(hooks, name), `#!/bin/sh\n: > "${mark.replaceAll("\\", "/")}"\n`);
      chmodSync(join(hooks, name), 0o755);
    }
    const global = join(dir, "global.gitconfig");
    writeFileSync(global, `[core]\n\thooksPath = ${hooks.replaceAll("\\", "/")}\n`);
    Object.assign(process.env, { GIT_DIR: join(real, ".git"), GIT_WORK_TREE: real, GIT_INDEX_FILE: join(real, ".git", "index"), GIT_CONFIG_GLOBAL: global });

    // What the other tests do: an origin, a credits run that pushes, and release notes read from a repository's tags.
    const work = join(dir, "work");
    mkdirSync(work);
    const { bare, git } = origin(work);
    const r = runner(work, bare, git, NEW);
    const { code, out } = await runBounded(r, { ...r.env, PATH: path });
    assert.equal(code, 0, out);
    assert.ok(git(work, "--git-dir", bare, "show", "main:README.md").includes(`(${url(NEW)})`));
    sandbox((sandboxDir, run, put) => {
      gitIn(sandboxDir, "init", "-q", "-b", "main");
      gitIn(sandboxDir, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "first");
      gitIn(sandboxDir, "tag", "v1.0.0");
      put("prs.json", [[]]);
      const body = put("body.md", "Notes\n");
      assert.match(run("release", "--tag", "v1.0.0", "--prs", join(sandboxDir, "prs.json"), "--body", body, "--out", join(sandboxDir, "out.md"), "--owner", OWNER, "--repo", REPO), /unchanged/);
    });
    restore();
    // The stand-in for the real repository is as it was.
    assert.equal(gitIn(real, "rev-parse", "HEAD"), head);
    assert.equal(gitIn(real, "log", "--format=%s"), "real");
    assert.deepEqual(readFileSync(join(real, ".git", "index")), index);
    assert.equal(gitIn(real, "status", "--porcelain"), "");
    assert.ok(!existsSync(mark), "a hook from the global config ran");
  } finally {
    restore();
    removeDir(t, dir);
  }
});

// --- the workflows' gh and jq steps, against a stand-in for gh ---

/**
 * Puts a stand-in for GitHub's gh in `bin`. It answers from files in `state`: pr.json for a pull request,
 * prs.json for the list of pull requests, view.<n>.json for the n-th `release view` (the last one again after
 * that), and it keeps a release edit's notes in edited.md. Every call is written to calls, one per line.
 * On Windows, and where no jq is installed, a stand-in for the only forms the workflow uses, `jq -j .body` and
 * `jq -r .body`, goes there too, and the test says so: anything else fails.
 */
const fakeGh = (t: { diagnostic: (message: string) => void }, bin: string, state: string, path: string) => {
  mkdirSync(bin, { recursive: true });
  mkdirSync(state, { recursive: true });
  writeFileSync(
    join(bin, "gh"),
    [
      "#!/usr/bin/env bash",
      'printf "%s\\n" "$*" >> "$FAKE_GH/calls"',
      'if [ "$1" = api ]; then',
      '  case "$*" in *"/pulls?"*) cat "$FAKE_GH/prs.json" ;; *) cat "$FAKE_GH/pr.json" ;; esac',
      'elif [ "$1 $2" = "release view" ]; then',
      '  n=$(( $(cat "$FAKE_GH/views" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$FAKE_GH/views"',
      '  while [ "$n" -gt 1 ] && [ ! -e "$FAKE_GH/view.$n.json" ]; do n=$((n - 1)); done',
      '  cat "$FAKE_GH/view.$n.json"',
      'elif [ "$1 $2 $4" = "release edit --notes-file" ]; then',
      '  cp "$5" "$FAKE_GH/edited.md"',
      "else",
      '  echo "fake gh: unexpected call: $*" >&2; exit 1',
      "fi",
      "",
    ].join("\n"),
  );
  chmodSync(join(bin, "gh"), 0o755);
  // jq.exe on Windows writes CRLF line ends with -j, and the workflow runs on ubuntu: there the stand-in goes first.
  const windows = process.platform === "win32";
  let jq = "";
  if (!windows) {
    try {
      jq = execFileSync(BASH, ["-c", "command -v jq"], { encoding: "utf8", env: { ...cleanEnv(), PATH: path }, stdio: ["ignore", "pipe", "ignore"] }).trim();
    } catch {
      jq = "";
    }
  }
  if (!jq) {
    t.diagnostic(`${windows ? "on Windows" : "no jq here"}: a stand-in for \`jq -j .body\` and \`jq -r .body\` is used`);
    writeFileSync(
      join(state, "jq.mjs"),
      [
        'import { readFileSync } from "node:fs";',
        "const [flag, filter, ...rest] = process.argv.slice(2);",
        'if (!["-j", "-r"].includes(flag) || filter !== ".body" || rest.length) {',
        '  console.error(`jq stand-in: only -j .body and -r .body, not ${process.argv.slice(2).join(" ")}`);',
        "  process.exit(2);",
        "}",
        'const body = JSON.parse(readFileSync(0, "utf8")).body;',
        'process.stdout.write(flag === "-r" ? `${body}\\n` : body);',
        "",
      ].join("\n"),
    );
    writeFileSync(join(bin, "jq"), '#!/usr/bin/env bash\nexec node "$FAKE_GH/jq.mjs" "$@"\n');
    chmodSync(join(bin, "jq"), 0o755);
  }
  return { calls: () => (existsSync(join(state, "calls")) ? readFileSync(join(state, "calls"), "utf8").trim().split("\n") : []) };
};

test("a credits run started by hand reads the pull request through gh", async (t) => {
  const path = nodePath();
  if (!bashGit(path)) {
    t.skip("no bash here");
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "credits-wf-"));
  try {
    const { bare, git } = origin(dir);
    const r = runner(dir, bare, git, NEW);
    const gh = fakeGh(t, join(dir, "bin"), join(dir, "gh"), path);
    writeFileSync(join(dir, "gh", "pr.json"), JSON.stringify(api(NEW, "By hand", "newcomer", ["documentation"])));
    const env = { ...r.env, GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_EVENT_PATH: join(dir, "missing.json"), PATH: `${join(dir, "bin")}${delimiter}${path}`, FAKE_GH: join(dir, "gh") };
    const { code, out } = await runBounded(r, env);
    assert.equal(code, 0, out);
    assert.deepEqual(gh.calls(), [`api repos/${REPO}/pulls/${NEW}`]);
    const text = git(dir, "--git-dir", bare, "show", "main:README.md");
    assert.ok(text.includes(readmeLine(pr(NEW, "By hand", "newcomer", ["documentation"]))), text.slice(-600));
  } finally {
    removeDir(t, dir);
  }
});

test("the release credits workflow edits the notes only when they need it and held still", async (t) => {
  const path = nodePath();
  if (!bashGit(path)) {
    t.skip("no bash here");
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "credits-rel-"));
  try {
    // A checkout with its tags, like actions/checkout with fetch-depth 0, and the script on it.
    const work = join(dir, "work");
    mkdirSync(join(work, "scripts"), { recursive: true });
    cpSync(join(import.meta.dirname, "../scripts/credits.mjs"), join(work, "scripts/credits.mjs"));
    const git = (...a: string[]) => gitIn(work, ...a);
    git("init", "-q", "-b", "main");
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "t");
    git("config", "commit.gpgsign", "false");
    const commit = (msg: string) => {
      git("commit", "-q", "--allow-empty", "-m", msg);
      return git("rev-parse", "HEAD");
    };
    commit("first");
    git("tag", "v1.0.0");
    const sha14 = commit("Offline voices (#14)");
    const sha15 = commit("Stop the player (#15)");
    git("tag", "-a", "v1.1.0", "-m", "release");
    const prs = [[api(14, P14.title, "espetro", ["enhancement"], { merge_commit_sha: sha14 }), api(15, P15.title, "zed", ["bug"], { merge_commit_sha: sha15 })]];
    const list = `**Contributors**\n${releaseLine(P14)}\n${releaseLine(P15)}`;
    const script = join(dir, "release.sh");
    writeFileSync(script, workflowRun("release-credits.yml", "List contributors in the release notes"));

    const go = async (tag: string, views: string[]) => {
      const state = join(dir, `gh-${Math.random().toString(36).slice(2)}`);
      const temp = join(dir, `temp-${Math.random().toString(36).slice(2)}`);
      mkdirSync(temp);
      const gh = fakeGh(t, join(dir, "bin"), state, path);
      writeFileSync(join(state, "prs.json"), JSON.stringify(prs));
      views.forEach((body, i) => writeFileSync(join(state, `view.${i + 1}.json`), JSON.stringify({ body })));
      const env = { ...cleanEnv(), PATH: `${join(dir, "bin")}${delimiter}${path}`, FAKE_GH: state, TAG: tag, RUNNER_TEMP: temp, GITHUB_REPOSITORY: REPO, GITHUB_REPOSITORY_OWNER: OWNER };
      const result = await runBounded({ clone: work, script }, env);
      const edited = join(state, "edited.md");
      return { ...result, calls: gh.calls(), edited: existsSync(edited) ? readFileSync(edited, "utf8") : null };
    };

    // The notes link to #14 on a line of what changed; they end in a newline, which jq -j keeps as it is.
    const notes = `## 1.1.0\n\n- Offline voices ([#14](${url(14)}))\n`;
    const once = await go("v1.1.0", [notes]);
    assert.equal(once.code, 0, once.out);
    assert.equal(once.edited, `${notes}\n${list}`);
    assert.deepEqual(once.calls.map((c) => c.split(" ").slice(0, 2).join(" ")), ["api --paginate", "release view", "release view", "release edit"]);

    // Already listed: nothing is saved.
    const done = await go("v1.1.0", [`${notes}\n${list}`]);
    assert.equal(done.code, 0, done.out);
    assert.equal(done.edited, null);
    assert.deepEqual(done.calls.slice(1), ["release view v1.1.0 --json body"]);

    // Edited by hand between the read and the save: read again, and the list goes under the new text.
    const changed = `${notes}\nThanks for testing!\n`;
    const again = await go("v1.1.0", [notes, changed, changed, changed]);
    assert.equal(again.code, 0, again.out);
    assert.equal(again.edited, `${changed}\n${list}`);

    // Still changing at every read: no save, and an error.
    const busy = await go("v1.1.0", [notes, changed, notes, changed, notes, changed]);
    assert.equal(busy.code, 1, busy.out);
    assert.equal(busy.edited, null);
    assert.match(busy.out, /::error::the release notes kept changing/);

    // A tag that is not a tag name never reaches gh.
    const bad = await go("-x;y", [notes]);
    assert.equal(bad.code, 1, bad.out);
    assert.match(bad.out, /::error::not a tag name/);
    assert.deepEqual(bad.calls, []);
  } finally {
    removeDir(t, dir);
  }
});
