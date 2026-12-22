import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  READMES,
  addPullRequest,
  addToRelease,
  cleanTitle,
  readPr,
  readmeLine,
  releaseLine,
  skipReason,
  tagFor,
} from "../scripts/credits.mjs";

const REPO = "impinethanku/speak-to-me-for-orca";
const OWNER = "impinethanku";
const EN = READMES["README.md"];
const KO = READMES["README.ko.md"];
const url = (n: number) => `https://github.com/${REPO}/pull/${n}`;
const pr = (n: number, title: string, login = "espetro", labels: string[] = ["enhancement"]) => ({ number: n, title, login, labels });
const entry = (p: ReturnType<typeof pr>) => ({ url: url(p.number), line: readmeLine(p, REPO) });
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

test("tagFor maps labels to Feat, Fix and Docs, with Feat winning over Fix", () => {
  assert.equal(tagFor(["enhancement"]), "Feat");
  assert.equal(tagFor(["bug"]), "Fix");
  assert.equal(tagFor(["documentation"]), "Docs");
  assert.equal(tagFor(["Bug", "Enhancement"]), "Feat");
  assert.equal(tagFor(["bug", "documentation"]), "Fix");
  assert.equal(tagFor(["question", "good first issue"]), "");
  assert.equal(tagFor([]), "");
});

test("readmeLine and releaseLine have the agreed shape", () => {
  assert.equal(
    readmeLine(P14, REPO),
    `- **Feat** [Offline voices on every OS](${url(14)}) by [@espetro](https://github.com/espetro)`,
  );
  assert.equal(readmeLine(P15, REPO), `- **Fix** [Stop the player when the panel closes](${url(15)}) by [@zed](https://github.com/zed)`);
  assert.equal(readmeLine(pr(16, "Typo", "abby", []), REPO), `- [Typo](${url(16)}) by [@abby](https://github.com/abby)`);
  assert.equal(releaseLine(P14, REPO), `- @espetro: [Offline voices on every OS](${url(14)}) (#14)`);
});

const HOSTILE = [
  "](https://evil.example) click",
  "[x](javascript:alert(1))",
  "<img src=x onerror=alert(1)>",
  "<!-- hide",
  "a | b | c",
  "`rm -rf ~` $(whoami) ${{ secrets.GITHUB_TOKEN }} \"; echo pwned; \"",
  "thanks @impinethanku and @everyone, see #1",
  "line one\nline two\r\n- **Fix** [fake](https://evil.example) by [@someone](https://github.com/someone)",
  "## heading\n```\nfence",
  "rtl \u202etxt.exe zero\u200bwidth",
  "![img](https://evil.example/x.png)",
  "*bold* _it_ ~~gone~~ $math$ &amp; &#64;",
];

test("cleanTitle keeps one plain line and escapes what Markdown or HTML would act on", () => {
  assert.equal(cleanTitle("Offline voices on every OS", 14), "Offline voices on every OS");
  assert.equal(cleanTitle("  two\n\nlines\t here  ", 1), "two lines here");
  assert.equal(cleanTitle("", 9), "Pull request #9");
  assert.equal(cleanTitle("\u200b\n", 9), "Pull request #9");
  assert.equal(cleanTitle("a".repeat(500), 1).length, 200);
  assert.ok(cleanTitle("a".repeat(500), 1).endsWith("…"));
  for (const title of HOSTILE) {
    const out = cleanTitle(title, 1);
    assert.ok(!/[\r\n\u200b\u202e]/.test(out), JSON.stringify(out));
    // Every special character is preceded by a backslash that is not itself escaped.
    const bare = out.replace(/\\[\\`*_[\]()<>|~&@#$]/g, "");
    assert.ok(!/[\\`*_[\]()<>|~&@#$]/.test(bare), `${JSON.stringify(title)} -> ${out}`);
  }
});

test("hostile titles stay inside one link on one list line", () => {
  for (const title of HOSTILE) {
    const line = readmeLine(pr(14, title), REPO);
    assert.ok(!line.includes("\n"));
    // Unescaped, the line holds exactly the two links the shape has.
    const plain = line.replace(/\\./g, "");
    assert.equal(plain.match(/\]\(/g)?.length, 2, line);
    assert.equal(plain.match(/\[/g)?.length, 2, line);
    assert.ok(!plain.includes("<") && !plain.includes("|") && !plain.includes("`"), line);
    const rel = releaseLine(pr(14, title), REPO).replace(/\\./g, "");
    assert.equal(rel.match(/\]\(/g)?.length, 1, rel);
    assert.ok(!rel.slice(1).includes("@") || rel.startsWith("- @espetro: ["), rel);
  }
});

test("addPullRequest starts the lead-in and list at the end of the Credits section", () => {
  const out = addPullRequest(readme("Built on Whalesong."), entry(P14), EN);
  assert.equal(out, readme(`Built on Whalesong.\n\n${LEAD}\n\n${readmeLine(P14, REPO)}`));
});

test("addPullRequest appends in merge order and lists a pull request once", () => {
  let out = addPullRequest(readme("Built on Whalesong."), entry(P14), EN);
  out = addPullRequest(out, entry(P15), EN);
  const late = pr(20, "Later one", "abby", ["documentation"]);
  out = addPullRequest(out, entry(late), EN);
  assert.equal(addPullRequest(out, entry(P14), EN), out);
  // The same author with a new pull request is a new line.
  const again = addPullRequest(out, entry(pr(21, "More from espetro")), EN);
  assert.equal(again.match(/\(https:\/\/github\.com\/espetro\)/g)?.length, 2);
  assert.equal(
    out,
    readme(`Built on Whalesong.\n\n${LEAD}\n\n${[P14, P15, late].map((p) => readmeLine(p, REPO)).join("\n")}`),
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
    `## 만든 사람들\n\nWhalesong을 바탕으로 만들었습니다.\n\n풀 리퀘스트를 보내 주신 분들께도 감사드립니다:\n\n${readmeLine(P14, REPO)}\n\n## 다음\n\n그대로.\n`,
  );
  assert.equal(addPullRequest(out, entry(P14), KO), out);
});

test("addPullRequest keeps CRLF files CRLF and refuses a missing heading", () => {
  const out = addPullRequest(readme("Built on Whalesong.").replace(/\n/g, "\r\n"), entry(P14), EN);
  assert.ok(!/[^\r]\n/.test(out));
  assert.throws(() => addPullRequest("# Nothing here\n", entry(P14), EN), /heading not found/);
});

test("addPullRequest keeps hand edits to the list and only appends", () => {
  const list = `- **Feat** [Hand written](https://github.com/x/y/pull/3) by @abby (thanks!)\n- a note someone added`;
  const body = `Built on Whalesong.\n\n${LEAD}\n\n${list}\n\nClosing words.`;
  const out = addPullRequest(readme(body), entry(P14), EN);
  assert.equal(out, readme(`Built on Whalesong.\n\n${LEAD}\n\n${list}\n${readmeLine(P14, REPO)}\n\nClosing words.`));
});

test("addPullRequest fills a lead-in that has no list yet", () => {
  assert.equal(
    addPullRequest(readme(LEAD), entry(P14), EN),
    readme(`${LEAD}\n\n${readmeLine(P14, REPO)}`),
  );
});

test("addPullRequest follows a lead-in a person reworded and a list with blank lines between items", () => {
  const reworded = `${LEAD} (huge thanks!)\n\n- first by hand\n\n- second by hand\n\nClosing words.`;
  const out = addPullRequest(readme(reworded), entry(P14), EN);
  assert.equal(out, readme(`${LEAD} (huge thanks!)\n\n- first by hand\n\n- second by hand\n${readmeLine(P14, REPO)}\n\nClosing words.`));
  assert.equal(out.split(LEAD).length, 2);
});

test("addPullRequest adds to the list of this repository's pull requests when the lead-in was rewritten", () => {
  const list = `${readmeLine(P14, REPO)}\n- **Docs** [By hand](${url(3)}) by @abby`;
  const body = `Built on Whalesong.\n\nThanks to everyone who sent a pull request:\n\n${list}\n\nClosing words.`;
  const out = addPullRequest(readme(body), entry(P15), EN);
  assert.equal(
    out,
    readme(`Built on Whalesong.\n\nThanks to everyone who sent a pull request:\n\n${list}\n${readmeLine(P15, REPO)}\n\nClosing words.`),
  );
  assert.ok(!out.includes(LEAD));
  // The same for the Korean README, with the lead-in gone altogether.
  const ko = `## 만든 사람들\n\nWhalesong을 바탕으로 만들었습니다.\n\n${readmeLine(P14, REPO)}\n\n## 다음\n`;
  assert.equal(addPullRequest(ko, entry(P15), KO), `## 만든 사람들\n\nWhalesong을 바탕으로 만들었습니다.\n\n${readmeLine(P14, REPO)}\n${readmeLine(P15, REPO)}\n\n## 다음\n`);
  // A list of another repository's pull requests, or an example in a code fence, is not that list.
  const other = `Thanks to everyone who sent a pull request:\n\n- [Elsewhere](https://github.com/x/y/pull/3) by @abby`;
  assert.equal(addPullRequest(readme(other), entry(P15), EN), readme(`${other}\n\n${LEAD}\n\n${readmeLine(P15, REPO)}`));
  const example = `Like this:\n\n\`\`\`md\n${readmeLine(P14, REPO)}\n\`\`\``;
  assert.equal(addPullRequest(readme(example), entry(P15), EN), readme(`${example}\n\n${LEAD}\n\n${readmeLine(P15, REPO)}`));
});

test("addPullRequest and addToRelease put the list after a sentence someone wrote under the lead-in or heading", () => {
  const out = addPullRequest(readme(`${LEAD}\nA sentence of my own.`), entry(P14), EN);
  assert.equal(out, readme(`${LEAD}\nA sentence of my own.\n\n${readmeLine(P14, REPO)}`));
  const item = { url: url(14), line: releaseLine(P14, REPO) };
  assert.equal(
    addToRelease("Notes\n\n**Contributors**\nThanks to everyone who helped!\n", [item]),
    `Notes\n\n**Contributors**\nThanks to everyone who helped!\n\n${item.line}\n`,
  );
});

test("addPullRequest ignores headings and example lines inside code fences", () => {
  const text = "## Credits\n\nText.\n\n```md\n## not a section\n```\n\n## Next\n";
  assert.equal(
    addPullRequest(text, entry(P14), EN),
    `## Credits\n\nText.\n\n\`\`\`md\n## not a section\n\`\`\`\n\n${LEAD}\n\n${readmeLine(P14, REPO)}\n\n## Next\n`,
  );
  const example = `## Credits\n\n\`\`\`md\n${LEAD}\n${readmeLine(P14, REPO)}\n\`\`\`\n`;
  const out = addPullRequest(example, entry(P14), EN);
  assert.equal(out, `${example}\n${LEAD}\n\n${readmeLine(P14, REPO)}\n`);
  const unclosed = addPullRequest("## Credits\n\n```\n\n## Next\n\nTail.\n", entry(P14), EN);
  assert.ok(unclosed.startsWith(`## Credits\n\n\`\`\`\n\n${LEAD}\n\n${readmeLine(P14, REPO)}\n\n## Next\n`));
});

test("addToRelease adds a Contributors list at the bottom and nothing twice", () => {
  const items = [14, 15].map((n) => ({ url: url(n), line: releaseLine(n === 14 ? P14 : P15, REPO) }));
  const body = "## 1.5.0\n\n- Something new\n";
  const out = addToRelease(body, items);
  assert.equal(out, `${body}\n**Contributors**\n${items[0].line}\n${items[1].line}`);
  assert.equal(addToRelease(out, items), out);
  assert.equal(addToRelease(body, []), body);
  assert.equal(addToRelease("", items.slice(0, 1)), `**Contributors**\n${items[0].line}`);
  // No newline at the end of the body.
  assert.equal(addToRelease("Notes", items.slice(0, 1)), `Notes\n\n**Contributors**\n${items[0].line}`);
  // Only the missing one is added to an existing list, hand edits stay.
  const hand = `${body}\n**Contributors**\n${items[0].line}\n- @friend: thanks for the idea\n`;
  assert.equal(addToRelease(hand, items), `${body}\n**Contributors**\n${items[0].line}\n- @friend: thanks for the idea\n${items[1].line}\n`);
  assert.equal(addToRelease("a\r\nb\r\n", items.slice(0, 1)), `a\r\nb\r\n\r\n**Contributors**\r\n${items[0].line}`);
});

test("addToRelease ignores a Contributors heading inside a code fence", () => {
  const body = "Use:\n```md\n**Contributors**\n```\n";
  const item = { url: url(14), line: releaseLine(P14, REPO) };
  assert.equal(addToRelease(body, [item]), `${body}\n**Contributors**\n${item.line}`);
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

const sandbox = (fn: (dir: string, run: (...args: string[]) => string, put: (name: string, data: unknown) => string) => void) => {
  const dir = mkdtempSync(join(tmpdir(), "credits-"));
  try {
    mkdirSync(join(dir, "scripts"));
    cpSync(join(import.meta.dirname, "../scripts/credits.mjs"), join(dir, "scripts/credits.mjs"));
    for (const file of Object.keys(READMES)) cpSync(join(import.meta.dirname, "..", file), join(dir, file));
    const run = (...args: string[]) =>
      execFileSync(process.execPath, [join(dir, "scripts/credits.mjs"), ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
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
    const first = pr(NEW, P14.title, "espetro", ["enhancement"]);
    const second = pr(NEW + 1, P15.title, "zed", ["bug"]);
    assert.match(go({ action: "closed", pull_request: api(NEW, P14.title, "espetro", ["enhancement"]) }), /README\.md: added/);
    assert.match(go(api(NEW + 1, P15.title, "zed", ["bug"])), /README\.md: added/);
    const read = () => Object.keys(READMES).map((f) => readFileSync(join(dir, f), "utf8"));
    const once = read();
    assert.match(go(api(NEW, P14.title, "espetro", ["enhancement"])), /already listed/);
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
      assert.deepEqual(listed(text), [...listed(real), readmeLine(first, REPO), readmeLine(second, REPO)]);
      assert.ok(section.trimEnd().endsWith(`\n${readmeLine(first, REPO)}\n${readmeLine(second, REPO)}`), section.slice(-400));
      for (const n of [NEW, NEW + 1]) assert.equal(text.split(`(${url(n)})`).length, 2, `${file} lists #${n} once`);
      assert.ok(section.includes(`\n\n${READMES[file as keyof typeof READMES].lead}\n\n`));
      assert.equal(text.split(READMES[file as keyof typeof READMES].lead).length, 2, file);
    }
  });
});

test("the command line leaves both READMEs alone when one heading is missing", () => {
  sandbox((dir, run, put) => {
    writeFileSync(join(dir, "README.ko.md"), "# 제목\n");
    const before = readFileSync(join(dir, "README.md"), "utf8");
    // A pull request README.md doesn't list, so a write to it would show.
    assert.ok(!before.includes(`(${url(NEW)})`));
    assert.throws(() => run("readme", "--pr-json", put("pr.json", api(NEW, "T", "espetro", [])), "--owner", OWNER, "--repo", REPO));
    assert.equal(readFileSync(join(dir, "README.md"), "utf8"), before);
  });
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

test("hostile titles through the command line add one clean line to each README", () => {
  sandbox((dir, run, put) => {
    for (const [i, title] of HOSTILE.entries()) {
      run("readme", "--pr-json", put("pr.json", api(NEW + i, title, "espetro", ["bug"])), "--owner", OWNER, "--repo", REPO);
    }
    const ours = HOSTILE.map((_, i) => `(${url(NEW + i)})`);
    for (const file of Object.keys(READMES)) {
      const added = readFileSync(join(dir, file), "utf8").split("\n").filter((l) => l.startsWith("- ") && ours.some((u) => l.includes(u)));
      assert.equal(added.length, HOSTILE.length);
      for (const l of added) assert.match(l, /^- \*\*Fix\*\* \[.*\]\(https:\/\/github\.com\/impinethanku\/speak-to-me-for-orca\/pull\/\d+\) by \[@espetro\]\(https:\/\/github\.com\/espetro\)$/);
    }
    const tags = (t: string) => t.match(/(^|[^\\])<img/g)?.length ?? 0;
    assert.equal(tags(readFileSync(join(dir, "README.md"), "utf8")), tags(readFileSync(join(import.meta.dirname, "../README.md"), "utf8")));
    assert.throws(() => run("readme", "--pr-json", put("pr.json", api(5, "T", "espetro", [])), "--owner", OWNER, "--repo", "bad repo"), /repository name/);
  });
});

test("release notes list outside pull requests merged since the previous tag, once", () => {
  sandbox((dir, run, put) => {
    const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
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
    const expected = `${notes}\n**Contributors**\n${releaseLine(pr(10, "Old one", "abby", []), REPO)}\n${releaseLine(P14, REPO)}\n${releaseLine(P15, REPO)}`;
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

/** The `run:` block of the "Commit changed credits" step, as it is in credits.yml. */
const workflowRun = () => {
  const lines = readFileSync(join(import.meta.dirname, "../.github/workflows/credits.yml"), "utf8").split(/\r?\n/);
  const step = lines.findIndex((l) => l.includes("name: Commit changed credits"));
  const at = lines.findIndex((l, i) => i > step && /^\s*run: \|\s*$/.test(l));
  assert.ok(step >= 0 && at > step, "run block not found in credits.yml");
  const indent = lines[at].search(/\S/);
  const body: string[] = [];
  for (const l of lines.slice(at + 1)) {
    if (l.trim() !== "" && l.search(/\S/) <= indent) break;
    body.push(l);
  }
  const cut = Math.min(...body.filter((l) => l.trim() !== "").map((l) => l.search(/\S/)));
  return body.map((l) => l.slice(cut)).join("\n") + "\n";
};

/** Where git is for bash, or '' when there is no bash that can run git and node. */
const bashGit = (path: string) => {
  try {
    const out = execFileSync("bash", ["-c", "node --version >/dev/null && command -v git"], { encoding: "utf8", env: { ...process.env, PATH: path }, stdio: ["ignore", "pipe", "ignore"] });
    return out.trim();
  } catch {
    return "";
  }
};

const nodePath = () => `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ""}`;

/** A bare "origin" with the real READMEs and script on main, in a fresh folder. */
const origin = (dir: string) => {
  const work = join(dir, "work");
  const bare = join(dir, "origin.git");
  mkdirSync(join(work, "scripts"), { recursive: true });
  cpSync(join(import.meta.dirname, "../scripts/credits.mjs"), join(work, "scripts/credits.mjs"));
  for (const file of Object.keys(READMES)) cpSync(join(import.meta.dirname, "..", file), join(work, file));
  const git = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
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
      ...process.env,
      GITHUB_EVENT_NAME: "pull_request_target",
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

/** Runs a workflow script the way GitHub runs `shell: bash` steps. */
const start = (r: { clone: string; script: string }, env: Record<string, string>) => {
  // Off Windows the run gets a process group of its own, so stopTree can end
  // everything it started, not only bash.
  const child = spawn("bash", ["--noprofile", "--norc", "-eo", "pipefail", r.script], {
    cwd: r.clone,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  const done = new Promise<{ code: number | null; out: string }>((resolve) => child.on("close", (code) => resolve({ code, out })));
  return { child, done };
};

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Ends a run and every process under it: killing bash alone leaves its git and the processes git started. */
const stopTree = (child: ReturnType<typeof spawn>) => {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  try {
    if (process.platform === "win32") execFileSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore" });
    else process.kill(-child.pid, "SIGKILL");
  } catch {
    // It ended on its own in the meantime.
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
    const deadline = Date.now() + 60_000;
    const inTime = (what: string) => assert.ok(Date.now() < deadline, `timed out ${what}: ${JSON.stringify([...results])}`);
    let rounds = 0;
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
    for (const r of runs) stopTree(r.child);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<boolean>((resolve) => (timer = setTimeout(resolve, 10_000, false)));
    const closed = await Promise.race([Promise.all(runs.map((r) => r.done)).then(() => true), late]);
    clearTimeout(timer);
    // On Windows a process that is still closing can hold a file for a moment.
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    if (passed) assert.ok(closed, "a run's processes did not end");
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
    const { code, out } = await start(r, { ...r.env, PATH: path }).done;
    assert.equal(code, 1, out);
    assert.match(out, /::error::could not push the credits after \d+ tries/);
    for (const file of Object.keys(READMES)) assert.ok(!git(dir, "--git-dir", bare, "show", `main:${file}`).includes(`(${url(NEW)})`));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
