import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() }, safeStorage: {} }))
vi.mock('./app-settings', () => ({ appSettings: () => ({}) }))

import type { BoardStart, TabStatus, WorkItem } from '../shared/types'
import { cloneState, removeWorktree } from './work-start'
import { mainsOf } from './card-session'
import { freshWorktree, headOf, idleFolders, reuseTab, toMainBranch } from './new-work'
import { arrived, claim, expectTabs, isReserved, release } from './worktree-claim'
import { readySet } from './worktree-ready'
import { dropNotes, type WorktreeSet } from './worktree-set'
import { worktreeWork } from './worktree-work'

let dir: string
let app: string
let lib: string
const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], {
    encoding: 'utf8',
    stdio: 'pipe'
  }).trim()

function clone(name: string): string {
  const origin = join(dir, 'origins', name)
  const path = join(dir, name)
  mkdirSync(origin, { recursive: true })
  git(origin, 'init', '-q', '-b', 'main')
  git(origin, 'commit', '-q', '--allow-empty', '-m', 'init')
  execFileSync('git', ['clone', '-q', origin, path])
  return path
}
const originHead = (name: string): string => git(join(dir, 'origins', name), 'rev-parse', 'HEAD')
const later = (name: string): string =>
  git(join(dir, 'origins', name), 'commit', '-q', '--allow-empty', '-m', 'later')
const share = (...dirs: string[]): void =>
  writeFileSync(
    join(app, '.claude/settings.local.json'),
    JSON.stringify({ permissions: { additionalDirectories: dirs } })
  )

const nobody = (): boolean => false
const main = { branch: null, base: 'origin/main' }

/** a set whose session came and went */
async function used(): Promise<WorktreeSet> {
  const { set } = await readySet(app, main)
  arrived(set.main)
  return set
}

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'worktree-ready-')))
  app = clone('app')
  lib = clone('lib')
  mkdirSync(join(app, '.claude'))
  writeFileSync(join(app, '.git/info/exclude'), '.claude\nnode_modules\n')
  share(lib)
})
afterEach(() => {
  expectTabs([])
  rmSync(dir, { recursive: true, force: true })
})

describe('readySet', () => {
  it('takes a finished set, every folder back on the latest main, what git ignores left', async () => {
    const set = await used()
    mkdirSync(join(set.main, 'node_modules'))
    git(set.copies[0].path, 'switch', '-q', '-c', 'fix/lib')
    later('app')
    later('lib')
    const res = await readySet(app, main, nobody)
    expect(res).toEqual({ set, reused: true })
    // the caller fetched before it named the base
    expect(git(set.copies[0].path, 'rev-parse', 'HEAD')).toBe(originHead('lib'))
    expect(git(set.copies[0].path, 'branch', '--show-current')).toBe('')
    expect(existsSync(join(set.main, 'node_modules'))).toBe(true)
  })

  it('leaves research notes alone until something is merged', async () => {
    const set = await used()
    writeFileSync(join(app, '.git/info/exclude'), '.claude\nresearch/\n')
    mkdirSync(join(set.main, 'research'))
    expect((await worktreeWork(set.main, 0)).stage).toBe('done')
    writeFileSync(join(set.main, 'research/x.md'), 'x')
    expect(await worktreeWork(set.main, 0)).toEqual({
      stage: 'unfinished',
      why: 'holds research notes, nothing merged'
    })
    expect((await readySet(app, main, nobody)).reused).toBe(false)
    expect(existsSync(join(set.main, 'research/x.md'))).toBe(true)
    await dropNotes(set.main)
    expect(existsSync(join(set.main, 'research'))).toBe(false)
    expect((await readySet(app, main, nobody)).set.dir).toBe(set.dir)
  })

  it('puts it on a new branch, or on one that is there', async () => {
    const set = await used()
    const fresh = { branch: 'fix/a', exists: false, base: 'origin/main' }
    expect((await readySet(app, fresh, nobody)).reused).toBe(true)
    expect(git(set.main, 'branch', '--show-current')).toBe('fix/a')
    arrived(set.main)
    git(app, 'branch', 'fix/b')
    const there = { branch: 'fix/b', exists: true, base: null }
    expect((await readySet(app, there, nobody)).set.dir).toBe(set.dir)
    expect(git(set.main, 'branch', '--show-current')).toBe('fix/b')
  })

  it('never gives one set to two starts', async () => {
    const set = await used()
    const [a, b] = await Promise.all([readySet(app, main, nobody), readySet(app, main, nobody)])
    expect(a.set.dir).not.toBe(b.set.dir)
    expect([a, b].filter((r) => r.reused).map((r) => r.set.dir)).toEqual([set.dir])
    // nor before its tab is there
    expect((await readySet(app, main, nobody)).reused).toBe(false)
  })

  it('leaves a set alone that holds work, in any of its folders', async () => {
    const set = await used()
    const copy = set.copies[0].path
    const untouched = async (): Promise<void> => {
      const head = git(copy, 'rev-parse', 'HEAD')
      const res = await readySet(app, main, nobody)
      expect(res.reused).toBe(false)
      expect(git(copy, 'rev-parse', 'HEAD')).toBe(head)
    }
    writeFileSync(join(copy, 'new.ts'), 'x')
    await untouched()
    git(copy, 'add', '.')
    git(copy, 'commit', '-q', '-m', 'on no branch')
    await untouched()
  })

  it('leaves a set alone that is in use, about to be, or holds something else', async () => {
    const set = await used()
    expect((await readySet(app, main, (d) => d === set.dir)).reused).toBe(false)
    expectTabs([join(set.main, 'src')])
    expect((await readySet(app, main, nobody)).reused).toBe(false)
    expectTabs([])
    writeFileSync(join(set.dir, 'notes.md'), 'x')
    expect((await readySet(app, main, nobody)).reused).toBe(false)
  })

  it('needs a copy of every folder the repo shares by now', async () => {
    const set = await used()
    share(lib, clone('extra'))
    const res = await readySet(app, main, nobody)
    expect(res.reused).toBe(false)
    expect(res.set.dir).not.toBe(set.dir)
    expect(res.set.copies).toHaveLength(2)
  })

  it('takes a new one when the branch is checked out elsewhere, and frees the set again', async () => {
    const set = await used()
    git(app, 'switch', '-q', '-c', 'fix/here')
    const here = { branch: 'fix/here', exists: true, base: null }
    await expect(readySet(app, here, nobody)).rejects.toThrow()
    expect(isReserved(set.dir)).toBe(false)
  })
})

describe('new work in a named set', () => {
  it('gets that one, not the last used one', async () => {
    const named = await used()
    await used()
    const res = await freshWorktree(named.main, 'x', nobody)
    expect(res).toMatchObject({ ok: true, dir: named.main, reused: true })
    expect(res.ok && res.note).toContain('was used before')
  })

  it('starting over in a set resets its copies too', async () => {
    const set = await used()
    git(set.copies[0].path, 'switch', '-q', '-c', 'fix/old')
    expect(await toMainBranch(set.main)).toEqual({ ok: true })
    expect(git(set.copies[0].path, 'branch', '--show-current')).toBe('')
  })

  it('does not start over while another tab is in one of its copies', async () => {
    const set = await used()
    const tab = (tabId: string, cwd: string): TabStatus =>
      ({ tabId, cwd, git: null, addedDirs: [], extraRepos: [], activity: 'idle' }) as never
    const deps = {
      snapshots: () => [tab('t1', set.main), tab('t2', set.copies[0].path)],
      toMain: vi.fn(),
      restart: vi.fn(),
      activate: vi.fn()
    }
    expect(await reuseTab(deps, 't1')).toMatchObject({ ok: false })
    expect(deps.toMain).not.toHaveBeenCalled()
    expect(deps.restart).not.toHaveBeenCalled()
  })

  it('a checkout git cannot read counts as holding changes', async () => {
    expect((await headOf(join(dir, 'gone'))).dirty).toBe(true)
  })

  it('a card does not switch only its main folder', async () => {
    const set = await used()
    const card = { kind: 'pr', ticket: null, prs: [{ branch: 'fix/z' }] } as unknown as WorkItem
    const start: BoardStart = { root: set.main, branch: 'fix/z', sure: true }
    expect(await cloneState(card, start, [])).toEqual({ kind: 'busy', why: 'on no branch' })
    // a worktree of the clone is still offered
    git(set.main, 'remote', 'set-url', 'origin', 'https://github.com/me/app.git')
    expect([...(await mainsOf([start]))]).toEqual([['app', app]])
  })
})

describe('idleFolders', () => {
  it('lists clean clones on main and finished sets, not what is taken', async () => {
    const set = await used()
    const open = await used()
    writeFileSync(join(open.copies[0].path, 'new.ts'), 'x')
    git(lib, 'switch', '-q', '-c', 'fix/lib')
    const ref = { host: 'github' as const, owner: 'me', repo: 'app' }
    const repos = [app, lib, set.main, open.main].map((root) => ({ root, ref }))
    expect([...(await idleFolders(repos, [], () => null))].sort()).toEqual([set.main, app].sort())
    const held = (f: string): string | null => (f === app ? 'held' : null)
    expect([...(await idleFolders(repos, [], held))]).toEqual([set.main])
  })
})

describe('removeWorktree', () => {
  it('waits for a set that is being changed to be free', async () => {
    const set = await used()
    claim(set.dir)
    expect(await removeWorktree(set.main)).toEqual({
      ok: false,
      error: 'a session is starting in it'
    })
    release(set.dir)
    let gone = (): void => {}
    const removal = removeWorktree(set.main, new Promise((r) => (gone = r)))
    expect((await readySet(app, main, nobody)).reused).toBe(false)
    gone()
    expect(await removal).toEqual({ ok: true })
    expect(existsSync(set.dir)).toBe(false)
  })
})
