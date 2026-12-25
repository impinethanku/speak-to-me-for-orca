// Credits for merged pull requests, in the README and in release notes.
//   node scripts/credits.mjs readme  --pr-json <file> --owner <owner> --repo <owner/name>
//   node scripts/credits.mjs release --tag <tag> --prs <file> --body <file> --out <file> --owner <owner> --repo <owner/name>
// `readme` adds a merged pull request's number to its author's list line in the
// Credits section of every file in READMES, or a line for an author who has none.
// `release` does the same in a "Contributors" list in release notes, with each
// pull request that section doesn't link yet, even one the notes link to elsewhere.
// Both skip bots and the repository owner, and running either again for the same
// pull request changes nothing. A link written as code does not count as one.
//
// Only a pull request's number and its author's user name are written, and the
// name only after it is checked to be a GitHub user name. Pull request data
// reaches this script as a JSON file, never as a shell word.
import { execFileSync } from 'node:child_process'
import { readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

// The only list of the READMEs that get credits; credits.yml commits README*.md.
export const READMES = {
  'README.md': { heading: '## Credits', lead: 'Thanks also to everyone who sent a pull request:' },
  'README.ko.md': { heading: '## 만든 사람들', lead: '풀 리퀘스트를 보내 주신 분들께도 감사드립니다:' },
  'README.zh-CN.md': { heading: '## 致谢', lead: '也感谢每一位提交 pull request 的人：' },
}

export const RELEASE_HEADING = '**Contributors**'
// GitHub user names: letters, digits and single hyphens, up to 39 characters.
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/
const TAG = /^[A-Za-z0-9][A-Za-z0-9._/+-]*$/

/** Why this author is not credited, or '' when they should be. */
export function skipReason(login, type, owner) {
  if (!login) return 'no login'
  if (type === 'Bot' || /\[bot\]$/i.test(login)) return 'bot'
  if (owner && login.toLowerCase() === owner.toLowerCase()) return 'repository owner'
  if (!LOGIN.test(login)) return 'not a GitHub user name'
  return ''
}

const pullUrl = (repo, number) => `https://github.com/${repo}/pull/${number}`
const pullLink = (url, number) => `[#${number}](${url})`

/** Marks lines that sit inside a closed code fence (from `from` on). */
function fenced(lines, from) {
  const mask = lines.map(() => false)
  let open = -1
  for (let i = from; i < lines.length; i++) {
    if (!/^\s*(```|~~~)/.test(lines[i])) continue
    if (open < 0) open = i
    else {
      for (let j = open; j <= i; j++) mask[j] = true
      open = -1
    }
  }
  return mask
}

const isItem = (line) => /^\s*[-*+] /.test(line)

const nextFilled = (lines, from, end) => {
  let k = from
  while (k < end && lines[k].trim() === '') k++
  return k
}

/** Where the list whose first item is lines[first] ends (blank lines between items are fine). */
function listEnd(lines, first, end) {
  let k = first
  let last = first
  while (k < end && isItem(lines[k])) {
    while (k < end && lines[k].trim() !== '') k++
    last = k
    k = nextFilled(lines, k, end)
  }
  return last
}

// Inline code: a run of backticks up to the next run of the same length, in the
// same paragraph, list item, quote or table row.
const CODE_SPAN = /(?<![`\\])(`+)(?!`)(?:(?!\n[ \t]*(?:\n|[-*+] |\d+[.)] |[>|#]))[\s\S])*?(?<!`)\1(?!`)/g

/** Whether lines[from] up to lines[to] show a link to `url`, which one written as code is not. */
const links = (lines, from, to, fence, url) =>
  lines
    .slice(from, to)
    .map((l, i) => (fence[from + i] ? '' : l))
    .join('\n')
    .replace(CODE_SPAN, '')
    .includes(`(${url})`)

/**
 * Puts `line` at the end of the list that follows lines[head] (blank lines
 * between items are fine). When no list follows, as when a person wrote a
 * sentence there, the new list goes after everything in the section, so what
 * was written stays where it is. Lines already there are kept as they are.
 */
function appendToList(lines, head, end, line) {
  const k = nextFilled(lines, head + 1, end)
  if (k < end && isItem(lines[k])) {
    lines.splice(listEnd(lines, k, end), 0, line)
  } else {
    let last = end
    while (last > head + 1 && lines[last - 1].trim() === '') last--
    // Without a blank line, a bold title right after would read as part of the new item.
    lines.splice(last, 0, '', line, ...(last === end && end < lines.length ? [''] : []))
  }
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const eolOf = (text) => (text.includes('\r\n') ? '\r\n' : '\n')

// The pull request links that follow an author's name. What comes after them,
// links included, is what a person wrote.
const CREDITS = /^(?:\s*,?\s*\[#\d+\]\([^)\s]*\/pull\/\d+\))*/

/**
 * Returns `text` with one pull request under the Credits heading: its number
 * goes after the numbers on its author's line, or at the end of a line that
 * says what each pull request added, and an author without a line
 * gets one at the end of the list, so authors are in the order of their first
 * merge. The lead-in and list are created at the end of the section the first
 * time. Hand edits are kept. A list that already links a pull request of this
 * repository is that list, however its lead-in was reworded. A pull request
 * the section already links, on any line, is not added again.
 */
export function addPullRequest(text, { url, login, number }, { heading, lead }) {
  const eol = eolOf(text)
  const lines = text.split(/\r?\n/)
  const start = lines.findIndex((l) => l.trimEnd() === heading)
  if (start < 0) throw new Error(`heading not found: ${heading}`)
  const inFence = fenced(lines, start + 1)
  let end = lines.findIndex((l, i) => i > start && !inFence[i] && /^#{1,2} /.test(l))
  if (end < 0) end = lines.length

  const inSection = (i) => i > start && i < end && !inFence[i]
  if (links(lines, start + 1, end, inFence, url)) return text
  // `login` passed skipReason, so it holds nothing a pattern would act on.
  const theirs = new RegExp(`^\\s*[-*+] \\[@${login}\\]\\(https://github\\.com/${login}\\):`, 'i')
  // A link to any pull request of this repository: the url without its number.
  const pulls = new RegExp(`\\]\\(${escapeRegExp(url.replace(/\d+$/, ''))}\\d+\\)`)
  const own = lines.findIndex((l, i) => inSection(i) && theirs.test(l))
  if (own >= 0) {
    const name = lines[own].match(theirs)[0].length
    const credits = lines[own].slice(name).match(CREDITS)[0]
    if (!credits && pulls.test(lines[own])) {
      lines[own] = `${lines[own].trimEnd()}, ${pullLink(url, number)}`
      return lines.join(eol)
    }
    const at = name + credits.length
    lines[own] = `${lines[own].slice(0, at)}${credits ? ',' : ''} ${pullLink(url, number)}${lines[own].slice(at)}`
    return lines.join(eol)
  }

  const line = `- [@${login}](https://github.com/${login}): ${pullLink(url, number)}`
  const listed = lines.findLastIndex((l, i) => inSection(i) && /^\s*[-*+] /.test(l) && pulls.test(l))
  const at = lines.findIndex((l, i) => inSection(i) && l.startsWith(lead))
  if (listed >= 0) {
    appendToList(lines, listed - 1, end, line)
  } else if (at >= 0) {
    appendToList(lines, at, end, line)
  } else {
    let last = end
    while (last > start + 1 && lines[last - 1].trim() === '') last--
    lines.splice(last, end - last, '', lead, '', line, '')
  }
  return lines.join(eol)
}

/**
 * Returns release notes with the given pull requests listed under
 * **Contributors**, at the very end, one line for each author. A pull request
 * linked after that heading, before the next `#` or `##` heading, is skipped: a
 * person may have grouped the list under smaller or bold titles. A link before
 * it, as on a line of what changed, does not count. Lines are only added or
 * changed before the first line that is all bold, which may start another
 * section. With nothing to add the body is returned as it came. A number is
 * added to a line only when the line holds
 * nothing but numbers: every other line, such as one that names a title, is left
 * as written, and its author gets a new line.
 */
export function addToRelease(body, items) {
  const eol = eolOf(body)
  const lines = body.split(/\r?\n/)
  const inFence = fenced(lines, 0)
  let head = -1
  lines.forEach((l, i) => {
    if (!inFence[i] && l.trim() === RELEASE_HEADING) head = i
  })
  // Links are looked for up to the next heading, and lines are changed only up to `end`, a bold title before it.
  const section = () => {
    const fence = fenced(lines, 0)
    const until = (pattern) => {
      const at = lines.findIndex((l, i) => i > head && !fence[i] && pattern.test(l))
      return at < 0 ? lines.length : at
    }
    const heading = until(/^#{1,2} /)
    return { fence, heading, end: Math.min(heading, until(/^\s{0,3}(\*\*|__)(?:(?!\1).)+\1\s*$/)) }
  }
  const listed = (url) => {
    if (head < 0) return false
    const { fence, heading } = section()
    return links(lines, head + 1, heading, fence, url)
  }
  const fresh = items.filter(({ url }) => !listed(url))
  if (fresh.length === 0) return body

  if (head < 0) {
    // One line for each author, in the order of their first pull request here.
    const authors = new Map()
    for (const item of fresh) authors.set(item.login, [...(authors.get(item.login) ?? []), pullLink(item.url, item.number)])
    const added = [RELEASE_HEADING, ...[...authors].map(([login, theirs]) => `- @${login}: ${theirs.join(', ')}`)].join(eol)
    if (body.trim() === '') return added
    return body + (/\n$/.test(body) ? eol : eol + eol) + added
  }
  for (const { url, login, number } of fresh) {
    const theirs = new RegExp(`^- @${login}: \\[#\\d+\\]\\([^)\\s]+\\)(, \\[#\\d+\\]\\([^)\\s]+\\))*\\s*$`, 'i')
    const { fence, end } = section()
    const own = lines.findLastIndex((l, i) => i > head && i < end && !fence[i] && theirs.test(l))
    if (own >= 0) lines[own] = `${lines[own].trimEnd()}, ${pullLink(url, number)}`
    else {
      // The section's first list, also when a sentence or a subheading comes before it.
      const first = lines.findIndex((l, i) => i > head && i < end && !fence[i] && isItem(l))
      appendToList(lines, first < 0 ? head : first - 1, end, `- @${login}: ${pullLink(url, number)}`)
    }
  }
  return lines.join(eol)
}

/** The fields this script uses from a pull request (event payload or REST API object). */
export function readPr(json) {
  const pr = json?.pull_request ?? json
  const number = pr?.number
  if (!Number.isSafeInteger(number) || number < 1) throw new Error('pull request number missing')
  return {
    number,
    login: pr.user?.login ?? '',
    type: pr.user?.type,
    merged: pr.merged === true || (pr.merged === undefined && !!pr.merged_at),
    base: pr.base?.ref,
    mergedAt: pr.merged_at ?? '',
    mergeSha: pr.merge_commit_sha ?? '',
  }
}

function git(root, ...args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

/** Commits released by `tag` since the previous release tag (all of them for the first tag). */
export function releasedCommits(root, tag) {
  if (!TAG.test(tag)) throw new Error(`not a tag name: ${tag}`)
  const ref = `refs/tags/${tag}`
  // A final release is compared with the last final release, not with a release candidate.
  const skip = tag.includes('-') ? [] : ['--exclude', '*-*']
  let previous = ''
  try {
    previous = git(root, 'describe', '--tags', '--abbrev=0', ...skip, `${ref}^{commit}^`)
  } catch {
    previous = ''
  }
  const range = previous ? [`refs/tags/${previous}..${ref}`] : [ref]
  return { previous, shas: new Set(git(root, 'rev-list', ...range).split('\n').filter(Boolean)) }
}

const opts = (values, ...names) => {
  for (const n of names) if (!values[n]) throw new Error(`--${n} is required`)
  if (values.repo && !REPO.test(values.repo)) throw new Error(`not a repository name: ${values.repo}`)
}

function runReadme(values, root) {
  // Without --owner the repository owner would be credited like anyone else.
  opts(values, 'pr-json', 'repo', 'owner')
  const pr = readPr(JSON.parse(readFileSync(values['pr-json'], 'utf8')))
  const base = values.base ?? 'main'
  if (!pr.merged || pr.base !== base) throw new Error(`#${pr.number} is not a pull request merged into ${base}`)
  const reason = skipReason(pr.login, pr.type, values.owner)
  if (reason) {
    console.log(`skipped #${pr.number} by ${pr.login || '(none)'}: ${reason}`)
    return
  }
  const entry = { url: pullUrl(values.repo, pr.number), login: pr.login, number: pr.number }
  // Work out every file before writing any, so a missing heading leaves them all untouched.
  const changes = Object.entries(READMES).map(([file, place]) => {
    const path = join(root, file)
    const before = readFileSync(path, 'utf8')
    return { file, path, before, after: addPullRequest(before, entry, place) }
  })
  for (const { file, path, before, after } of changes) {
    if (after === before) {
      console.log(`${file}: #${pr.number} already listed`)
    } else {
      writeFileSync(path, after)
      console.log(`${file}: added #${pr.number}`)
    }
  }
}

function runRelease(values, root) {
  opts(values, 'tag', 'prs', 'body', 'out', 'repo')
  const { shas } = releasedCommits(root, values.tag)
  const all = JSON.parse(readFileSync(values.prs, 'utf8')).flat()
  const items = all
    .map(readPr)
    .filter((p) => p.merged && p.base === 'main' && p.mergeSha && shas.has(p.mergeSha))
    .filter((p) => !skipReason(p.login, p.type, values.owner))
    .sort((a, b) => a.mergedAt.localeCompare(b.mergedAt) || a.number - b.number)
    .map((p) => ({ url: pullUrl(values.repo, p.number), login: p.login, number: p.number }))
  const body = readFileSync(values.body, 'utf8')
  const next = addToRelease(body, items)
  writeFileSync(values.out, next)
  console.log(next === body ? `${values.tag}: release notes unchanged` : `${values.tag}: release notes updated (${items.length} outside pull request(s) in this release)`)
}

function main() {
  const [command, ...args] = process.argv.slice(2)
  const { values } = parseArgs({
    args,
    options: {
      'pr-json': { type: 'string' },
      repo: { type: 'string' },
      owner: { type: 'string' },
      base: { type: 'string' },
      tag: { type: 'string' },
      prs: { type: 'string' },
      body: { type: 'string' },
      out: { type: 'string' },
    },
  })
  const root = join(dirname(fileURLToPath(import.meta.url)), '..')
  if (command === 'readme') runReadme(values, root)
  else if (command === 'release') runRelease(values, root)
  else throw new Error('usage: credits.mjs readme|release ...')
}

// Run only as a command, not when imported. The path Node was given can go
// through a symbolic link (macOS temporary folders do) while import.meta.url is
// the real path, so both are compared as real paths.
const realPath = (path) => {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

if (process.argv[1] && realPath(fileURLToPath(import.meta.url)) === realPath(process.argv[1])) {
  try {
    main()
  } catch (e) {
    console.error(`::error::${String(e.message).replace(/[\r\n]+/g, ' ')}`)
    process.exit(1)
  }
}
