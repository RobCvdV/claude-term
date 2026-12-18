import { execFileSync } from 'child_process'
import { mkdtempSync, realpathSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() }, safeStorage: {} }))
vi.mock('./app-settings', () => ({ appSettings: () => ({ worktreeSetup: { app: 'npm ci' } }) }))
vi.mock('./ticket-status', () => ({ forgetTicket: vi.fn() }))
vi.mock('./jira-client', () => ({
  fetchTicket: vi.fn(async (key: string) => ({
    key,
    type: 'Bug',
    summary: 'Fix the login',
    description: 'It breaks.'
  })),
  claimTicket: vi.fn(async () => [])
}))

import { prepareWorktreeTab } from './worktree-tab'

let dir: string
let repo: string
const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim()

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'worktree-tab-')))
  const origin = join(dir, 'origin.git')
  repo = join(dir, 'app')
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin])
  execFileSync('git', ['init', '-q', '-b', 'main', repo])
  // a hosted-looking remote, so the repo is known as `app`, served from the local bare repo
  const url = 'https://github.com/me/app.git'
  git(repo, 'config', `url.${origin}.insteadOf`, url)
  git(repo, 'remote', 'add', 'origin', url)
  git(repo, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'a')
  git(repo, 'push', '-q', 'origin', 'main')
  git(repo, 'remote', 'set-head', 'origin', 'main')
  git(repo, 'switch', '-q', '-c', 'feature/busy')
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('prepareWorktreeTab', () => {
  it('puts a new branch from the default branch in a worktree next to the main clone', async () => {
    const res = await prepareWorktreeTab(repo, 'feature/new')
    expect(res).toEqual({
      ok: true,
      dir: join(dir, '.worktrees', 'app', 'feature-new'),
      branch: 'feature/new',
      created: true,
      launch: { claude: true, setup: 'npm ci' },
      warnings: []
    })
    if (!res.ok) return
    expect(git(res.dir, 'branch', '--show-current')).toBe('feature/new')
    expect(git(res.dir, 'rev-parse', 'HEAD')).toBe(git(repo, 'rev-parse', 'origin/main'))

    // from inside that worktree, the next one still goes next to the main clone
    const next = await prepareWorktreeTab(res.dir, 'main', 'check the build')
    expect(next).toMatchObject({
      ok: true,
      dir: join(dir, '.worktrees', 'app', 'main'),
      created: false
    })
    if (next.ok)
      expect(next.launch.prompt).toMatch(/^check the build\n\nThis is a fresh git worktree/)
  })

  it("starts a ticket's branch and hands the session the ticket", async () => {
    const res = await prepareWorktreeTab(repo, 'MTX-7')
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.branch).toContain('MTX-7')
    expect(git(res.dir, 'branch', '--show-current')).toBe(res.branch)
    expect(res.launch.prompt).toContain("I'm starting on MTX-7 — Fix the login")
    expect(res.launch.prompt).toContain('`npm ci` ran in the terminal')
  })

  it('says why when the branch cannot be had', async () => {
    expect(await prepareWorktreeTab(repo, 'feature/busy')).toMatchObject({ ok: false })
    expect(await prepareWorktreeTab(repo, 'bad..name')).toMatchObject({ ok: false })
    // same folder name as feature/new's worktree, another branch
    expect(await prepareWorktreeTab(repo, 'feature-new')).toMatchObject({
      ok: false,
      error: expect.stringContaining('already holds feature/new')
    })
    expect(await prepareWorktreeTab(tmpdir(), 'x')).toMatchObject({ ok: false })
  })
})
