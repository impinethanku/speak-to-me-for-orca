import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
    go({ action: "closed", pull_request: api(14, P14.title, "espetro", ["enhancement"]) });
    go(api(15, P15.title, "zed", ["bug"]));
    const read = () => Object.keys(READMES).map((f) => readFileSync(join(dir, f), "utf8"));
    const once = read();
    assert.match(go(api(14, P14.title, "espetro", ["enhancement"])), /already listed/);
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
      assert.ok(section.trimEnd().endsWith(`\n\n${readmeLine(P14, REPO)}\n${readmeLine(P15, REPO)}`), section.slice(-400));
      assert.ok(section.includes(`\n\n${READMES[file as keyof typeof READMES].lead}\n\n`));
    }
  });
});

test("the command line leaves both READMEs alone when one heading is missing", () => {
  sandbox((dir, run, put) => {
    writeFileSync(join(dir, "README.ko.md"), "# 제목\n");
    const before = readFileSync(join(dir, "README.md"), "utf8");
    assert.throws(() => run("readme", "--pr-json", put("pr.json", api(14, "T", "espetro", [])), "--owner", OWNER, "--repo", REPO));
    assert.equal(readFileSync(join(dir, "README.md"), "utf8"), before);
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
      const out = run("readme", "--pr-json", put("pr.json", api(14, P14.title, "espetro", ["enhancement"])), "--owner", OWNER, "--repo", REPO);
      assert.match(out, /README\.md: added #14/);
      for (const file of Object.keys(READMES)) assert.ok(readFileSync(join(dir, file), "utf8").includes(`(${url(14)})`), file);
    } finally {
      rmSync(outer, { recursive: true, force: true });
    }
  });
});

test("hostile titles through the command line add one clean line to each README", () => {
  sandbox((dir, run, put) => {
    for (const [i, title] of HOSTILE.entries()) {
      run("readme", "--pr-json", put("pr.json", api(100 + i, title, "espetro", ["bug"])), "--owner", OWNER, "--repo", REPO);
    }
    for (const file of Object.keys(READMES)) {
      const added = readFileSync(join(dir, file), "utf8").split("\n").filter((l) => l.includes("/pull/1") && l.startsWith("- "));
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
