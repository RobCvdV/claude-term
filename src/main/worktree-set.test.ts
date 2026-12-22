import { execFileSync } from 'child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() }, safeStorage: {} }))
vi.mock('./app-settings', () => ({
  appSettings: () => ({ worktreeSetup: { 'mendrix-mobile-next': 'npm ci', lib: 'make' } })
}))

import { nameOf } from '../shared/status-folders'
import type { BoardStart, TabStatus, WorkItem } from '../shared/types'
import { addWorktree, cloneState, listWorktrees, localRepos } from './work-start'
import {
  createSet,
  extraFolders,
  mainClone,
  removeWithSet,
  setOf,
  worktreeOn
} from './worktree-set'
import { setupFor } from './worktree-setup'

let dir: string
const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], {
    encoding: 'utf8',
    stdio: 'pipe'
  }).trim()

/** a clone of its own origin, one commit behind it, on a branch of its own */
function clone(name: string, repo = name): string {
  const origin = join(dir, 'origins', `${name}.git`)
  const path = join(dir, name)
  const url = `https://github.com/me/${repo}.git`
  mkdirSync(join(dir, 'origins'), { recursive: true })
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin])
  execFileSync('git', ['init', '-q', '-b', 'main', path])
  git(path, 'config', `url.${origin}.insteadOf`, url)
  git(path, 'remote', 'add', 'origin', url)
  git(path, 'commit', '-q', '--allow-empty', '-m', 'a')
  git(path, 'push', '-q', 'origin', 'main')
  git(path, 'remote', 'set-head', 'origin', 'main')
  git(path, 'switch', '-q', '-c', 'feature/busy')
  return path
}

let next: string
let lib: string
const sets = (): string[] => readdirSync(join(dir, '.worktrees')).sort()
const detached = (path: string): string[] => ['--detach', path, 'origin/main']

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'worktree-set-')))
  next = clone('mendrix-mobile-next')
  lib = clone('lib')
  mkdirSync(join(dir, 'notes'))
  mkdirSync(join(next, '.claude'))
  writeFileSync(join(next, '.git/info/exclude'), '.claude\n')
  writeFileSync(
    join(next, '.claude/settings.local.json'),
    JSON.stringify({ permissions: { additionalDirectories: [lib, join(dir, 'notes')] } })
  )
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('createSet', () => {
  it('puts the worktree and a copy of each extra checkout side by side, under their own names', async () => {
    const set = await createSet(next, detached)
    expect(set.main).toBe(join(dir, '.worktrees/next-2/mendrix-mobile-next'))
    expect(set.copies).toEqual([{ path: join(dir, '.worktrees/next-2/lib'), original: lib }])
    expect(git(set.main, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('HEAD')
    expect(git(join(set.dir, 'lib'), 'rev-parse', 'HEAD')).toBe(
      git(lib, 'rev-parse', 'origin/main')
    )
    // the clones themselves stay as they were
    expect(git(lib, 'branch', '--show-current')).toBe('feature/busy')
    expect(setOf(join(set.main, 'src/x.ts'))).toEqual(set)
    expect(setOf(next)).toBeNull()
  })

  it('hands the session its copies for the shared folders, and what has none as it is', async () => {
    const set = await createSet(next, detached)
    expect(extraFolders(set.main)).toEqual([join(set.dir, 'lib'), join(dir, 'notes')])
    expect(extraFolders(next)).toEqual([lib, join(dir, 'notes')])
    expect(await setupFor(set)).toBe("npm ci; (cd '../lib' && make)")
  })

  it('numbers on from the checkouts and sets there are, also two at once', async () => {
    mkdirSync(join(dir, 'mendrix-mobile-next-2'))
    const second = clone('next-MTX-12', 'mendrix-mobile-next')
    const made = await Promise.all([
      createSet(next, detached),
      createSet(next, detached),
      createSet(second, detached)
    ])
    expect(sets()).toEqual(['next-3', 'next-4', 'next-5'])
    expect(made[2].main).toMatch(/next-\d\/mendrix-mobile-next$/)
    expect(made.map((s) => nameOf(s.main)).sort()).toEqual(['next-3', 'next-4', 'next-5'])
    expect(nameOf(made[0].copies[0].path)).toMatch(/^next-\d\/lib$/)
  })

  it('leaves nothing behind when it fails halfway', async () => {
    await expect(createSet(next, (p) => [p, 'no-such-branch'])).rejects.toThrow()
    rmSync(join(lib, '.git/HEAD'))
    await expect(createSet(next, detached)).rejects.toThrow()
    expect(sets()).toEqual([])
    expect(git(next, 'worktree', 'list').split('\n')).toHaveLength(1)
  })

  it('finds a branch in its set, not in the clone', async () => {
    const set = await createSet(next, (p) => ['-b', 'fix/x', p, 'origin/main'])
    expect(await worktreeOn(next, 'fix/x')).toBe(set.main)
    expect(await worktreeOn(next, 'feature/busy')).toBeNull()
  })

  it('finds the checkout of a repo whose git folder is elsewhere, like a submodule', async () => {
    const sub = join(dir, 'sub')
    execFileSync('git', ['init', '-q', '--separate-git-dir', join(dir, 'modules-sub'), sub])
    expect(await mainClone(sub)).toBe(sub)
    expect(await mainClone((await createSet(next, detached)).main)).toBe(next)
  })

  it('goes beside a set, not in it, when asked from inside one', async () => {
    const set = await createSet(next, detached)
    const other = await createSet(set.main, detached)
    expect(other.dir).toBe(join(dir, '.worktrees/next-3'))
    expect(other.copies[0].original).toBe(lib)
  })

  it('a card finds the branch worked on in a copy, and no other card may switch it', async () => {
    const set = await createSet(next, detached)
    const copy = join(set.dir, 'lib')
    git(copy, 'switch', '-q', '-c', 'fix/lib')
    expect((await localRepos([next, lib])).map((r) => r.root)).toContain(copy)
    const card = { kind: 'pr', ticket: null, prs: [{ branch: 'fix/lib' }] } as unknown as WorkItem
    const start = (branch: string): BoardStart => ({ root: copy, branch, sure: true })
    const tab = {
      tabId: 't1',
      cwd: set.main,
      git: { branch: 'HEAD' },
      extraRepos: [{ root: copy, git: { branch: 'fix/lib' }, ci: null }]
    } as unknown as TabStatus
    expect(await cloneState(card, start('fix/lib'), [tab])).toEqual({ kind: 'here', tabId: 't1' })
    expect(await cloneState(card, start('fix/lib'), [])).toEqual({ kind: 'free' })
    expect(await cloneState(card, start('fix/y'), [])).toEqual({
      kind: 'busy',
      why: 'belongs to next-2/lib'
    })
    expect(await addWorktree(card, lib)).toMatchObject({ ok: true, start: { root: copy } })
  })

  it('offers only the main one as a place to work', async () => {
    const set = await createSet(next, detached)
    const roots = (await localRepos([next, join(set.dir, 'lib')])).map((r) => r.root)
    expect(roots).toContain(set.main)
    expect(roots).toContain(lib)
    expect(roots).not.toContain(join(set.dir, 'lib'))
  })
})

describe('listWorktrees', () => {
  it('judges a set by all its folders', async () => {
    const set = await createSet(next, detached)
    const copy = join(set.dir, 'lib')
    const list = async (open: string[] = []): Promise<unknown> => {
      const repos = (await localRepos([next])).filter((r) => r.root === set.main)
      return (await listWorktrees(repos, [], new Set(open), new Set()))[0]
    }
    expect(await list()).toMatchObject({ stale: 'holds no work', dirty: false, inUse: false })
    git(copy, 'switch', '-q', '-c', 'fix/lib')
    git(copy, 'commit', '-q', '--allow-empty', '-m', 'b')
    expect(await list()).toMatchObject({ stale: null })
    // its own branch is merged and gone, the copy's was never pushed
    git(set.main, 'switch', '-q', '-c', 'fix/x')
    git(set.main, 'push', '-q', '-u', 'origin', 'fix/x')
    git(set.main, 'push', '-q', 'origin', ':fix/x')
    git(set.main, 'fetch', '-q', '--prune')
    expect(await list()).toMatchObject({ branch: 'fix/x', stale: null })
    git(copy, 'push', '-q', '-u', 'origin', 'fix/lib')
    expect(await list(['fix/lib'])).toMatchObject({ stale: null })
    expect(await list()).toMatchObject({ stale: 'branch deleted upstream' })
    git(copy, 'push', '-q', 'origin', ':fix/lib')
    git(copy, 'fetch', '-q', '--prune')
    expect(await list()).toMatchObject({ stale: 'branch deleted upstream' })
    writeFileSync(join(copy, 'new.ts'), '')
    expect(await list()).toMatchObject({ dirty: true })
  })
})

describe('removeWithSet', () => {
  it('takes the whole set, and keeps the branches', async () => {
    const set = await createSet(next, (p) => ['-b', 'fix/x', p, 'origin/main'])
    git(join(set.dir, 'lib'), 'switch', '-q', '-c', 'fix/lib')
    git(join(set.dir, 'lib'), 'commit', '-q', '--allow-empty', '-m', 'b')
    await removeWithSet(set.main)
    expect(sets()).toEqual([])
    expect(git(next, 'branch', '--list', 'fix/x')).toContain('fix/x')
    expect(git(lib, 'branch', '--list', 'fix/lib')).toContain('fix/lib')
    expect(git(lib, 'worktree', 'list').split('\n')).toHaveLength(1)
  })

  it('takes nothing when a copy still has work only it holds', async () => {
    const set = await createSet(next, detached)
    const copy = join(set.dir, 'lib')
    writeFileSync(join(copy, 'new.ts'), '')
    await expect(removeWithSet(set.main)).rejects.toThrow('lib has uncommitted changes')
    git(copy, 'add', '.')
    git(copy, 'commit', '-q', '-m', 'on no branch')
    await expect(removeWithSet(set.main)).rejects.toThrow('lib has commits on no branch')
    expect(existsSync(set.main) && existsSync(copy)).toBe(true)
  })
})
