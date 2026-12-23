// Credits for merged pull requests, in the README and in release notes.
//   node scripts/credits.mjs readme  --pr-json <file> --owner <owner> --repo <owner/name>
//   node scripts/credits.mjs release --tag <tag> --prs <file> --body <file> --out <file> --owner <owner> --repo <owner/name>
// `readme` adds one list line per merged pull request to the Credits section of
// every file in READMES. `release` adds a "Contributors" list to release
// notes, with each pull request that list doesn't have yet, even one the notes
// link to elsewhere. Both skip bots and the repository owner, and running either
// again for the same pull request changes nothing.
//
// Pull request titles are text written by strangers. They only ever reach this
// script as data (a JSON file, never a shell word), and every title is cleaned
// and Markdown-escaped before it is written anywhere.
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
const MAX_TITLE = 200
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

/** Feat, Fix, Docs or '' from a pull request's label names. */
export function tagFor(labels) {
  const names = new Set(labels.map((n) => String(n).toLowerCase()))
  if (names.has('enhancement')) return 'Feat'
  if (names.has('bug')) return 'Fix'
  if (names.has('documentation')) return 'Docs'
  return ''
}

/**
 * A pull request title as one line of safe Markdown link text: control,
 * zero-width and direction characters become spaces, runs of white space
 * collapse, the length is capped, and every character Markdown or HTML could
 * act on gets a backslash (a title cannot close the link, start a tag, add a
 * table cell, or mention anyone).
 */
export function cleanTitle(title, number) {
  let t = String(title ?? '')
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const chars = [...t]
  if (chars.length > MAX_TITLE) t = chars.slice(0, MAX_TITLE - 1).join('').trimEnd() + '…'
  if (!t) return `Pull request #${number}`
  return t.replace(/[\\`*_[\]()<>|~&@#$]/g, '\\$&')
}

const pullUrl = (repo, number) => `https://github.com/${repo}/pull/${number}`
const profile = (login) => `[@${login}](https://github.com/${login})`

/** One README list line: `- **Feat** [Title](url) by [@login](...)`. */
export function readmeLine(pr, repo) {
  const tag = tagFor(pr.labels)
  const text = `[${cleanTitle(pr.title, pr.number)}](${pullUrl(repo, pr.number)}) by ${profile(pr.login)}`
  return `- ${tag ? `**${tag}** ` : ''}${text}`
}

/** One release-notes list line: `- @login: [Title](url) (#14)`. */
export function releaseLine(pr, repo) {
  return `- @${pr.login}: [${cleanTitle(pr.title, pr.number)}](${pullUrl(repo, pr.number)}) (#${pr.number})`
}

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

/**
 * Puts `line` at the end of the list that follows lines[head] (blank lines
 * between items are fine). When no list follows, as when a person wrote a
 * sentence there, the new list goes after everything in the section, so what
 * was written stays where it is. Lines already there are kept as they are.
 */
function appendToList(lines, head, end, line) {
  const next = (from) => {
    let k = from
    while (k < end && lines[k].trim() === '') k++
    return k
  }
  const isItem = (k) => k < end && /^\s*[-*+] /.test(lines[k])
  let k = next(head + 1)
  if (isItem(k)) {
    let last = k
    while (isItem(k)) {
      while (k < end && lines[k].trim() !== '') k++
      last = k
      k = next(k)
    }
    lines.splice(last, 0, line)
  } else {
    let last = end
    while (last > head + 1 && lines[last - 1].trim() === '') last--
    lines.splice(last, 0, '', line)
  }
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const eolOf = (text) => (text.includes('\r\n') ? '\r\n' : '\n')

/**
 * Returns `text` with a list line for one pull request under the Credits
 * heading. The lead-in and list are created at the end of the section the
 * first time; after that the line goes to the end of the list, so hand edits
 * are kept and the order is the order of merging. A list that already links a
 * pull request of this repository is that list, however its lead-in was
 * reworded. A pull request whose link is already in the section is not added
 * again.
 */
export function addPullRequest(text, { url, line }, { heading, lead }) {
  const eol = eolOf(text)
  const lines = text.split(/\r?\n/)
  const start = lines.findIndex((l) => l.trimEnd() === heading)
  if (start < 0) throw new Error(`heading not found: ${heading}`)
  const inFence = fenced(lines, start + 1)
  let end = lines.findIndex((l, i) => i > start && !inFence[i] && /^#{1,2} /.test(l))
  if (end < 0) end = lines.length

  const inSection = (i) => i > start && i < end && !inFence[i]
  if (lines.some((l, i) => inSection(i) && l.includes(`(${url})`))) return text

  // A link to any pull request of this repository: the url without its number.
  const pulls = new RegExp(`\\]\\(${escapeRegExp(url.replace(/\d+$/, ''))}\\d+\\)`)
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
 * **Contributors**, at the very end. The existing text is never changed; a
 * pull request already in that list is skipped, while a link to it elsewhere
 * in the notes, as on a line of what changed, does not count; with nothing to
 * add the body is returned as it came.
 */
export function addToRelease(body, items) {
  const eol = eolOf(body)
  const lines = body.split(/\r?\n/)
  const inFence = fenced(lines, 0)
  let head = -1
  lines.forEach((l, i) => {
    if (!inFence[i] && l.trim() === RELEASE_HEADING) head = i
  })
  const listed = (url) => head >= 0 && lines.some((l, i) => i > head && !inFence[i] && l.includes(`(${url})`))
  const fresh = items.filter(({ url }) => !listed(url))
  if (fresh.length === 0) return body

  if (head >= 0) {
    for (const { line } of fresh) appendToList(lines, head, lines.length, line)
    return lines.join(eol)
  }
  const section = [RELEASE_HEADING, ...fresh.map((f) => f.line)].join(eol)
  if (body.trim() === '') return section
  return body + (/\n$/.test(body) ? eol : eol + eol) + section
}

/** The fields this script uses from a pull request (event payload or REST API object). */
export function readPr(json) {
  const pr = json?.pull_request ?? json
  const number = pr?.number
  if (!Number.isSafeInteger(number) || number < 1) throw new Error('pull request number missing')
  return {
    number,
    title: typeof pr.title === 'string' ? pr.title : '',
    login: pr.user?.login ?? '',
    type: pr.user?.type,
    labels: (pr.labels ?? []).map((l) => l?.name).filter((n) => typeof n === 'string'),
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
  const entry = { url: pullUrl(values.repo, pr.number), line: readmeLine(pr, values.repo) }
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
    .map((p) => ({ url: pullUrl(values.repo, p.number), line: releaseLine(p, values.repo) }))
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
