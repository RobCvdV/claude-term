import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'child_process'
import { chmodSync, existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

vi.mock('./app-settings', () => ({ appSettings: () => ({}) }))

import type { GitInfo, TabStatus } from '../shared/types'
import { folderBusy, freshWorktree, reuseTab, toMainBranch, type ReuseDeps } from './new-work'
import { withLoginPath } from './shell-env'

const clean = { branch: 'main', changed: 0, unpushed: 0, ahead: 0, prKnown: true } as GitInfo
const tab = (over: Partial<TabStatus>): TabStatus =>
  ({
    tabId: 't1',
    cwd: '/src/app',
    claudeActive: true,
    activity: 'idle',
    git: clean,
    extraRepos: [],
    sessionName: 'Login fix',
    ...over
  }) as TabStatus
const onMain = { branch: 'main', dirty: false }

describe('folderBusy', () => {
  it('is free for a clean checkout on main with no session in it', () => {
    expect(folderBusy('/src/app', [], onMain, null)).toBeNull()
    expect(folderBusy('/src/app', [tab({ claudeActive: false })], onMain, null)).toBeNull()
  })

  it('names what holds it', () => {
    const pr = { number: 3, review: 'pending', draft: false } as GitInfo['pr']
    const review = tab({ git: { ...clean, branch: 'fix/x', pr } })
    expect(folderBusy('/src/app', [review], onMain, null)).toBe(
      '"Login fix" in-review: PR #3 open, waiting for review'
    )
    expect(folderBusy('/src/app', [tab({})], onMain, null)).toBe('"Login fix" has a session in it')
    expect(folderBusy('/src/app', [], { branch: 'fix/x', dirty: false }, null)).toBe(
      'it is on fix/x'
    )
    expect(folderBusy('/src/app', [], { branch: 'main', dirty: true }, null)).toBe(
      'it has uncommitted changes'
    )
    expect(folderBusy('/src/app', [], onMain, 'held')).toBe('held')
    expect(folderBusy('/src/app', [], { branch: 'HEAD', dirty: false }, null)).toBe(
      'it is on a detached HEAD'
    )
  })
})

describe('reuseTab', () => {
  const deps = (snaps: TabStatus[]): ReuseDeps & { log: string[] } => {
    const log: string[] = []
    return {
      log,
      snapshots: () => snaps,
      toMain: async (f) => (log.push(`main ${f}`), { ok: true }),
      restart: async (t, p) => void log.push(`restart ${t} ${p}`),
      activate: (t) => void log.push(`activate ${t}`)
    }
  }

  it('puts a done session back on main and starts it over with the prompt', async () => {
    const d = deps([tab({})])
    expect(await reuseTab(d, 't1', 'Add the page')).toEqual({ ok: true, folder: '/src/app' })
    expect(d.log).toEqual(['main /src/app', 'restart t1 Add the page', 'activate t1'])
  })

  it('refuses one whose PR waits, or whose folder another session shares', async () => {
    const pr = { number: 3, review: 'approved', draft: false } as GitInfo['pr']
    const review = deps([tab({ git: { ...clean, branch: 'fix/x', pr } })])
    expect(await reuseTab(review, 't1', 'x')).toEqual({
      ok: false,
      error: '"Login fix" is in-review: PR #3 open, approved'
    })
    expect(review.log).toEqual([])
    const shared = deps([tab({}), tab({ tabId: 't2', sessionName: 'Other' })])
    expect(await reuseTab(shared, 't1', 'x')).toEqual({
      ok: false,
      error: '"Other" also works in /src/app'
    })
    expect(shared.log).toEqual([])
  })
})

describe('worktrees and main for new work', () => {
  let dir = ''
  let origin = ''
  let app = ''
  const git = (cwd: string, ...args: string[]): string =>
    execFileSync('git', ['-C', cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], {
      encoding: 'utf8'
    }).trim()

  beforeAll(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'new-work-')))
    origin = join(dir, 'origin')
    execFileSync('git', ['init', '-q', '-b', 'main', origin])
    git(origin, 'commit', '-q', '--allow-empty', '-m', 'init')
    execFileSync('git', ['clone', '-q', origin, join(dir, 'app')])
    app = join(dir, 'app')
    git(app, 'switch', '-q', '-c', 'fix/x')
    git(app, 'commit', '-q', '--allow-empty', '-m', 'fix')
    git(origin, 'commit', '-q', '--allow-empty', '-m', 'later')
  })
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  it('makes a worktree at origin main, beside the clone', async () => {
    const res = await freshWorktree(app, 'Add the login page', 'it is on fix/x')
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.dir).toBe(join(dir, '.worktrees', 'app', 'add-the-login-page'))
    expect(git(res.dir, 'rev-parse', 'HEAD')).toBe(git(origin, 'rev-parse', 'HEAD'))
    expect(res.note).toContain('because it is on fix/x')
    const again = await freshWorktree(app, 'Add the login page', 'x')
    expect(again.ok && again.dir).toBe(`${res.dir}-2`)
    expect(existsSync(res.dir)).toBe(true)
  })

  it('puts a clean clone back on an up-to-date main', async () => {
    expect(await toMainBranch(app)).toEqual({ ok: true })
    expect(git(app, 'branch', '--show-current')).toBe('main')
    expect(git(app, 'rev-parse', 'HEAD')).toBe(git(origin, 'rev-parse', 'HEAD'))
  })
})

describe('a worktree of a repo whose checkout runs a filter, like Git LFS', () => {
  let dir = ''
  let app = ''
  let bin = ''
  const { PATH: path, GIT_CONFIG_GLOBAL, GIT_CONFIG_NOSYSTEM } = process.env
  const git = (cwd: string, ...args: string[]): string =>
    execFileSync('git', ['-C', cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], {
      encoding: 'utf8'
    }).trim()

  beforeAll(() => {
    // only this repo's filter, not the machine's own git-lfs setup
    process.env.GIT_CONFIG_GLOBAL = '/dev/null'
    process.env.GIT_CONFIG_NOSYSTEM = '1'
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'new-work-lfs-')))
    bin = join(dir, 'bin')
    execFileSync('mkdir', [bin])
    writeFileSync(join(bin, 'git-lfs-fake'), '#!/bin/sh\ncat\n')
    chmodSync(join(bin, 'git-lfs-fake'), 0o755)
    const origin = join(dir, 'origin')
    execFileSync('git', ['init', '-q', '-b', 'main', origin])
    writeFileSync(join(origin, '.gitattributes'), '*.bin filter=lfs\n')
    writeFileSync(join(origin, 'a.bin'), 'data\n')
    git(origin, 'add', '.')
    git(origin, 'commit', '-q', '-m', 'init')
    app = join(dir, 'app')
    execFileSync('git', ['clone', '-q', origin, app])
    git(app, 'config', 'filter.lfs.smudge', 'git-lfs-fake smudge %f')
    git(app, 'config', 'filter.lfs.required', 'true')
  })
  afterAll(() => {
    for (const [k, v] of Object.entries({ PATH: path, GIT_CONFIG_GLOBAL, GIT_CONFIG_NOSYSTEM })) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    rmSync(dir, { recursive: true, force: true })
  })

  it('says what is missing when the filter is not on PATH, and leaves no worktree', async () => {
    process.env.PATH = path
    const res = await freshWorktree(app, 'No filter', 'it has uncommitted changes')
    expect(res).toEqual({
      ok: false,
      error:
        'the repository uses Git LFS, but git-lfs was not found (install it with "brew install git-lfs")'
    })
    expect(existsSync(join(dir, '.worktrees', 'app', 'no-filter'))).toBe(false)
    expect(git(app, 'worktree', 'list').split('\n')).toHaveLength(1)
  })

  it('checks out once the login PATH that holds the filter is on PATH', async () => {
    process.env.PATH = withLoginPath(bin, path)
    const res = await freshWorktree(app, 'With filter', 'it has uncommitted changes')
    expect(res.ok).toBe(true)
    if (res.ok) expect(git(res.dir, 'show', 'HEAD:a.bin')).toBe('data')
  })
})
