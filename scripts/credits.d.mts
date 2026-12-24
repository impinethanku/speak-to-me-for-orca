export interface Place {
  heading: string
  lead: string
}
export interface Entry {
  url: string
  login: string
  number: number
}
export interface Pr {
  number: number
  login: string
  type: string | undefined
  merged: boolean
  base: string | undefined
  mergedAt: string
  mergeSha: string
}
export const READMES: Record<'README.md' | 'README.ko.md' | 'README.zh-CN.md', Place>
export const RELEASE_HEADING: string
export function skipReason(login: string, type: string | undefined, owner: string | undefined): string
export function addPullRequest(text: string, entry: Entry, place: Place): string
export function addToRelease(body: string, items: Entry[]): string
export function readPr(json: unknown): Pr
export function releasedCommits(root: string, tag: string): { previous: string; shas: Set<string> }
