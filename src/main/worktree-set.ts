import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  writeFileSync
} from 'fs'
import { basename, dirname, join } from 'path'
import { parseRemote } from '../shared/repo-links'
import { nameOf } from '../shared/status-folders'
import { git } from './jira-start'
import { settingsAddedDirs } from './project-dirs'

/** Where worktrees go, next to their repo and out of the sibling scan. */
export const WORKTREES = '.worktrees'
/** in a set's folder: what it holds */
const RECORD = '.claude-term-set.json'

/** A repo's worktree and its own copies of the extra folders, together in one folder. */
export interface WorktreeSet {
  dir: string
  main: string
  copies: SetCopy[]
}

export interface SetCopy {
  path: string
  /** the shared folder it stands in for */
  original: string
}

interface SetRecord {
  main: string
  copies: { name: string; original: string }[]
}

function readSet(dir: string): WorktreeSet | null {
  try {
    const rec = JSON.parse(readFileSync(join(dir, RECORD), 'utf8')) as SetRecord
    const copies = rec.copies
      .map((c) => ({ path: join(dir, c.name), original: c.original }))
      .filter((c) => existsSync(c.path))
    return { dir, main: join(dir, rec.main), copies }
  } catch {
    return null
  }
}

/** The set `path` is in; null outside one. */
export function setOf(path: string): WorktreeSet | null {
  const m = /^(.*\/\.worktrees\/[^/]+)\/[^/]/.exec(path)
  return m && readSet(m[1])
}

/** A set's copy of an extra folder: no place to start work of its own. */
export const isSetCopy = (root: string): boolean =>
  !!setOf(root)?.copies.some((c) => c.path === root)

/** The settings' extra folders as a session in `cwd` should use them: its set's copies for the shared ones. */
export function extraFolders(cwd: string): string[] {
  const set = setOf(cwd)
  const dirs = settingsAddedDirs(cwd)
  if (!set) return dirs
  const own = dirs.map((d) => set.copies.find((c) => c.original === d)?.path ?? d)
  return [...new Set([...own, ...set.copies.map((c) => c.path), set.main])].filter(
    (d) => d !== cwd && !cwd.startsWith(d + '/')
  )
}

/** The repo's own name, whatever its folder is called: scripts expect that one. */
async function repoName(root: string): Promise<string> {
  const url = await git(root, ['config', '--get', 'remote.origin.url']).catch(() => '')
  return parseRemote(url)?.repo ?? basename(root).replace(/-\d+$/, '')
}

/** An empty folder for a set of repo `base`: `next-4` when next to -3 checkouts are there already. */
function claimFolder(parent: string, base: string): string {
  const core = nameOf(base)
  mkdirSync(join(parent, WORKTREES), { recursive: true })
  for (let n = 2; ; n++) {
    if (existsSync(join(parent, `${base}-${n}`)) || existsSync(join(parent, `${core}-${n}`)))
      continue
    const dir = join(parent, WORKTREES, `${core}-${n}`)
    try {
      mkdirSync(dir)
      return dir
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
    }
  }
}

/** The main clone of the repo `dir` is in, also from inside one of its worktrees. */
export async function mainClone(dir: string): Promise<string> {
  const common = await git(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  // a submodule's git folder is not in its checkout
  return basename(common) === '.git' ? dirname(common) : git(dir, ['rev-parse', '--show-toplevel'])
}

/** origin's main branch after a fetch, e.g. `origin/main`. */
export async function mainRef(root: string): Promise<string> {
  await git(root, ['fetch', '--prune', 'origin'], 30_000).catch(() => {
    // offline → the refs we have
  })
  const head = await git(root, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']).catch(
    () => ''
  )
  if (head) return head
  for (const ref of ['origin/main', 'origin/master']) {
    if (await git(root, ['rev-parse', '--verify', '--quiet', ref]).catch(() => '')) return ref
  }
  throw new Error('no main branch on origin')
}

/** A big repo with LFS files checks out slowly. */
const WORKTREE_ADD_MS = 180_000

/**
 * A worktree of `repo` in a set of its own, with a copy of every extra folder
 * its settings share. `add` is what `git worktree add` gets besides the path.
 */
export async function createSet(
  repo: string,
  add: (path: string) => string[]
): Promise<WorktreeSet> {
  const root = await mainClone(repo)
  const own = await repoName(root)
  const dir = claimFolder(dirname(root), own)
  const main = join(dir, own)
  try {
    await git(root, ['worktree', 'add', ...add(main)], WORKTREE_ADD_MS)
    const names = new Set([basename(main)])
    const wanted: { name: string; original: string }[] = []
    for (const original of settingsAddedDirs(root)) {
      const name = await repoName(original)
      // what is no checkout can't be copied, and stays shared
      if (names.has(name) || !existsSync(join(original, '.git'))) continue
      names.add(name)
      wanted.push({ name, original })
    }
    // all of them settle first: what is still being made can't be undone
    const made = await Promise.allSettled(
      wanted.map(async ({ name, original }) => {
        const clone = await mainClone(original)
        const base = await mainRef(clone).catch(() => 'HEAD')
        await git(clone, ['worktree', 'add', '--detach', join(dir, name), base], WORKTREE_ADD_MS)
      })
    )
    const failed = made.find((r) => r.status === 'rejected')
    if (failed) throw failed.reason
    const record: SetRecord = { main: basename(main), copies: wanted }
    writeFileSync(join(dir, RECORD), JSON.stringify(record, null, 2))
    return readSet(dir)!
  } catch (e) {
    await undo(dir)
    throw e
  }
}

/** Nothing worked in it yet: whatever got made goes again. */
async function undo(dir: string): Promise<void> {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    const clone = await mainClone(path).catch(() => null)
    if (clone) await git(clone, ['worktree', 'remove', '--force', path], 30_000).catch(() => {})
  }
  try {
    rmdirSync(dir)
  } catch {
    // something is left: better seen than deleted
  }
}

/** The worktree under `.worktrees/` that has `branch` checked out. */
export async function worktreeOn(root: string, branch: string): Promise<string | null> {
  const list = await git(root, ['worktree', 'list', '--porcelain'])
  for (const entry of list.split('\n\n')) {
    const path = /^worktree (.+)$/m.exec(entry)?.[1]
    if (
      path?.includes(`/${WORKTREES}/`) &&
      entry.split('\n').includes(`branch refs/heads/${branch}`)
    )
      return existsSync(path) ? path : null
  }
  return null
}

/** A copy with commits that are on no remote, unless its branch was merged and deleted there. */
export async function holdsUnpushed(path: string): Promise<boolean> {
  if ((await git(path, ['rev-list', '--count', 'HEAD', '--not', '--remotes'])) === '0') return false
  const branch = await git(path, ['branch', '--show-current'])
  if (!branch) return true
  const ref = ['for-each-ref', '--format=%(upstream:track)', `refs/heads/${branch}`]
  return !(await git(path, ref)).includes('[gone]')
}

/** What would be lost if `path` went, or null: its branches stay in the repo. */
async function unsaved(path: string): Promise<string | null> {
  if (await git(path, ['status', '--porcelain'])) return 'uncommitted changes'
  const kept = await git(path, ['for-each-ref', '--contains', 'HEAD', '--count=1'])
  return kept ? null : 'commits on no branch'
}

/** Remove a worktree through its main clone, with its whole set if it has one; branches stay. */
export async function removeWithSet(root: string): Promise<void> {
  const set = setOf(root)
  const members = set ? [...set.copies.map((c) => c.path), set.main].filter(existsSync) : [root]
  for (const path of members) {
    const why = await unsaved(path)
    if (why) throw new Error(`${basename(path)} has ${why}`)
  }
  for (const path of members) {
    await git(await mainClone(path), ['worktree', 'remove', path], 60_000)
  }
  if (!set) return
  for (const own of [RECORD, '.DS_Store']) rmSync(join(set.dir, own), { force: true })
  // fails when something else was put there
  rmdirSync(set.dir)
}

/** For a session in a set: which folders are its own. */
export function setNote(set: WorktreeSet): string | null {
  if (!set.copies.length) return null
  return (
    'claude-term: this session has its own copy of the extra folders, detached at their main branch.' +
    ' Work in the copies, not in the shared originals; make a branch in one before you commit there.\n' +
    set.copies.map((c) => `- ${c.path} (not ${c.original})`).join('\n')
  )
}
