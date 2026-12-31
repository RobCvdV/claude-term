import { execFileSync } from 'child_process'
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import type { CiInfo, MergedPr } from '../shared/types'
import { StatusServer } from './status-server'
import { worktreeWork } from './worktree-work'

const pr = vi.hoisted(() => ({ merged: null as object | null }))
vi.mock('./pr-links', () => ({
  branchPullRequest: () => ({ pr: null, merged: pr.merged as MergedPr | null, known: true })
}))

const SEC = 1_000
const ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 'a',
  GIT_AUTHOR_EMAIL: 'a@b',
  GIT_COMMITTER_NAME: 'a',
  GIT_COMMITTER_EMAIL: 'a@b'
}
const path = process.env.PATH
const realGit = execFileSync('/usr/bin/which', ['git'], { encoding: 'utf8' }).trim()
let dir = ''
let log = ''

const git = (cwd: string, ...args: string[]): string =>
  execFileSync(realGit, ['-C', cwd, ...args], { encoding: 'utf8', env: ENV, stdio: 'pipe' }).trim()
let made = 0
/** A repo with a remote, on a feature branch with one commit. */
function repo(): string {
  const root = join(dir, `repo-${++made}`)
  execFileSync(realGit, ['init', '-q', '-b', 'main', root], { env: ENV })
  git(root, 'commit', '-q', '--allow-empty', '-m', 'x')
  git(root, 'remote', 'add', 'origin', `https://github.com/a/r${made}.git`)
  git(root, 'update-ref', 'refs/remotes/origin/main', 'main')
  git(root, 'switch', '-qc', 'feature/a')
  git(root, 'commit', '-q', '--allow-empty', '-m', 'x')
  return root
}
const change = (root: string): void => writeFileSync(join(root, `f${++made}`), 'x')
/** The git commands since the last call, by folder. */
function asked(): string[] {
  const all = readFileSync(log, 'utf8').split('\n').filter(Boolean)
  writeFileSync(log, '')
  return all
}
/** Git gives no answer in this folder; null: it does everywhere. */
const noAnswerIn = (root: string | null): void => writeFileSync(join(dir, 'dead'), root ?? '')

interface World {
  server: StatusServer
  /** the timer's refresh, this much later */
  later: (seconds: number) => Promise<void>
  changed: (tab: string) => number | undefined
}
async function world(tabs: Record<string, string[]>): Promise<World> {
  const server = new StatusServer()
  const inner = server as unknown as {
    refreshGit: (tabId: string) => Promise<void>
    refreshAllGit: () => void
  }
  const refresh = inner.refreshGit.bind(server)
  let running: Promise<void>[] = []
  inner.refreshGit = (tabId) => {
    const run = refresh(tabId)
    running.push(run)
    return run
  }
  const settle = async (): Promise<void> => {
    await Promise.all(running)
    running = []
  }
  for (const [id, [cwd, ...added]] of Object.entries(tabs)) server.registerTab(id, cwd, added)
  await settle()
  return {
    server,
    later: async (seconds) => {
      vi.setSystemTime(Date.now() + seconds * SEC)
      inner.refreshAllGit()
      await settle()
    },
    changed: (tab) => server.snapshot(tab)?.git?.changed
  }
}
const hook = (server: StatusServer, tabId: string, name: string): void =>
  (
    server as unknown as { handleHook: (t: string, e: { hook_event_name: string }) => void }
  ).handleHook(tabId, { hook_event_name: name })

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'git-refresh-')))
  log = join(dir, 'log')
  writeFileSync(
    join(dir, 'git'),
    `#!/bin/sh\necho "$@" >> '${log}'\ndead=$(cat '${dir}/dead')\n[ -n "$dead" ] && case "$*" in *"$dead "*) kill -TERM $$ ;; esac\nexec '${realGit}' "$@"\n`
  )
  chmodSync(join(dir, 'git'), 0o755)
  process.env.PATH = `${dir}:${path}`
})
afterAll(() => {
  process.env.PATH = path
  rmSync(dir, { recursive: true, force: true })
})
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  pr.merged = null
  noAnswerIn(null)
  writeFileSync(log, '')
})
afterEach(() => {
  vi.useRealTimers()
})

it('looks once at a folder that several tabs have', async () => {
  const [app, lib] = [repo(), repo()]
  const w = await world({ one: [app, lib], two: [app, lib], three: [lib, app] })
  const looks = asked().filter((l) => l.includes(' status '))
  expect(looks).toHaveLength(2)
  expect(looks.join()).toContain(app)
  expect(looks.join()).toContain(lib)
  expect(w.server.snapshot('two')?.git?.branch).toBe('feature/a')
  expect(w.server.snapshot('three')?.extraRepos.map((r) => r.root)).toEqual([app])
})

it('takes two commands per folder while a session works and no branch moves', async () => {
  const app = repo()
  const w = await world({ one: [app] })
  hook(w.server, 'one', 'UserPromptSubmit')
  asked()
  change(app)
  await w.later(10)
  expect(asked()).toHaveLength(2)
  expect(w.changed('one')).toBe(1)
  git(app, 'commit', '-q', '--allow-empty', '-m', 'x')
  await w.later(10)
  expect(w.server.snapshot('one')?.git?.ahead).toBe(2)
})

it('leaves the folders of a quiet tab alone for a minute', async () => {
  const app = repo()
  const w = await world({ one: [app] })
  await w.later(20)
  asked()
  change(app)
  await w.later(10)
  await w.later(10)
  expect(asked()).toEqual([])
  expect(w.changed('one')).toBe(0)
  await w.later(45)
  expect(w.changed('one')).toBe(1)
})

it('reads them again soon after a hook, a shell command, or you looking at the tab', async () => {
  const app = repo()
  const w = await world({ one: [app] })
  await w.later(30)
  const stirs = [
    () => hook(w.server, 'one', 'Stop'),
    () => w.server.setShellCommand('one', null),
    () => w.server.stir('one')
  ]
  for (const [i, stir] of stirs.entries()) {
    await w.later(20)
    change(app)
    stir()
    await w.later(6)
    expect(w.changed('one')).toBe(i + 1)
  }
})

it('keeps reading while background work of the session runs, not while it only waits', async () => {
  const app = repo()
  const w = await world({ one: [app] })
  const tab = (w.server as unknown as { tabs: Map<string, { background: object[] }> }).tabs.get(
    'one'
  )!
  await w.later(30)
  tab.background = [{ kind: 'monitor', label: 'x', since: null }]
  change(app)
  await w.later(10)
  expect(w.changed('one')).toBe(0)
  tab.background = [{ kind: 'subagent', label: 'x', since: null }]
  await w.later(10)
  expect(w.changed('one')).toBe(1)
})

it('shows a merge on a quiet tab at once, without asking git about its files', async () => {
  const app = repo()
  const w = await world({ one: [app] })
  await w.later(20)
  asked()
  pr.merged = { url: 'u', number: 1, head: git(app, 'rev-parse', 'HEAD') }
  await w.later(10)
  expect(w.server.snapshot('one')?.git).toMatchObject({ mergedPr: pr.merged, afterMerge: 0 })
  expect(asked().filter((l) => !l.includes('rev-list'))).toEqual([])
  await w.later(10)
  expect(asked()).toEqual([])
})

it('keeps what it shows when git gives no answer, and tries again', async () => {
  const [app, lib] = [repo(), repo()]
  const w = await world({ one: [app, lib] })
  hook(w.server, 'one', 'UserPromptSubmit')
  change(app)
  noAnswerIn(lib)
  await w.later(10)
  expect(w.changed('one')).toBe(1)
  expect(w.server.snapshot('one')?.extraRepos).toMatchObject([{ git: { branch: 'feature/a' } }])
  change(app)
  noAnswerIn(app)
  await w.later(10)
  expect(w.changed('one')).toBe(1)
  expect(await worktreeWork(app)).toMatchObject({ stage: 'unknown' })
  noAnswerIn(null)
  await w.later(10)
  expect(w.changed('one')).toBe(2)
})

it('asks a quiet tab again soon after no answer', async () => {
  const app = repo()
  const w = await world({ one: [app] })
  change(app)
  noAnswerIn(app)
  await w.later(70)
  noAnswerIn(null)
  await w.later(10)
  expect(w.changed('one')).toBe(1)
})

it('reads the last changes of a background session that went idle', async () => {
  const app = repo()
  const w = await world({ one: [app] })
  await w.later(30)
  const transcript = join(dir, 'transcript')
  writeFileSync(transcript, 'x')
  const inner = w.server as unknown as {
    attached: Map<string, object>
    pollAttached: () => void
  }
  w.server.markClaudeActive('one', 's')
  w.server.markAttached('one', 's', null)
  Object.assign(inner.attached.get('one')!, { transcriptPath: transcript })
  const wrote = (secondsAgo: number): void => {
    const at = Date.now() / SEC - secondsAgo
    utimesSync(transcript, at, at)
    inner.pollAttached()
  }
  wrote(0)
  expect(w.server.snapshot('one')?.activity).toBe('busy')
  await w.later(10)
  change(app)
  wrote(600)
  expect(w.server.snapshot('one')?.activity).toBe('idle')
  await w.later(10)
  expect(w.changed('one')).toBe(1)
})

it('keeps the CI result of an extra folder', async () => {
  const [app, lib] = [repo(), repo()]
  const w = await world({ one: [app, lib] })
  const ci = { state: 'success' } as unknown as CiInfo
  w.server.setRepoCi('one', lib, ci)
  hook(w.server, 'one', 'Stop')
  change(lib)
  await w.later(10)
  expect(w.server.snapshot('one')?.extraRepos).toMatchObject([{ ci, git: { changed: 1 } }])
})

it('looks again when asked for the state right now', async () => {
  const app = repo()
  await world({ one: [app] })
  expect((await worktreeWork(app)).dirty).toBeFalsy()
  change(app)
  expect((await worktreeWork(app)).dirty).toBe(true)
})
