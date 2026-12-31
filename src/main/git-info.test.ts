import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MergedPr } from '../shared/types'
import { gitInfo } from './git-info'

const merged = vi.hoisted(() => ({ head: null as string | null }))
const open = vi.hoisted(() => ({ pr: null as object | null, known: true }))
vi.mock('./pr-links', () => ({
  branchPullRequest: () => ({
    pr: open.pr,
    merged: merged.head
      ? ({ url: 'u', number: 1, head: merged.head } as unknown as MergedPr)
      : null,
    known: open.known
  })
}))

const ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 'a',
  GIT_AUTHOR_EMAIL: 'a@b',
  GIT_COMMITTER_NAME: 'a',
  GIT_COMMITTER_EMAIL: 'a@b'
}
let dir = ''
const run = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: ENV, stdio: 'pipe' }).trim()
let files = 0
const commit = (cwd: string): string => {
  writeFileSync(join(cwd, `f${++files}`), 'x')
  run(cwd, 'add', '-A')
  run(cwd, 'commit', '-qm', 'x')
  return run(cwd, 'rev-parse', 'HEAD')
}

/** A clone of a fresh remote with two commits on its main branch. */
function clone(name: string, main = 'main'): string {
  const [seed, remote, repo] = ['seed', 'git', 'repo'].map((k) => join(dir, `${name}.${k}`))
  execFileSync('git', ['init', '-q', '-b', main, seed], { env: ENV })
  commit(seed)
  commit(seed)
  execFileSync('git', ['clone', '-q', '--bare', seed, remote], { env: ENV, stdio: 'pipe' })
  execFileSync('git', ['clone', '-q', remote, repo], { env: ENV, stdio: 'pipe' })
  return repo
}
/** Someone else's commit on the remote's `branch`, fetched. */
function fetched(repo: string, branch = 'main'): void {
  const other = `${repo}-other${++files}`
  execFileSync(
    'git',
    ['clone', '-q', '-b', branch, run(repo, 'remote', 'get-url', 'origin'), other],
    {
      env: ENV,
      stdio: 'pipe'
    }
  )
  commit(other)
  run(other, 'push', '-q')
  run(repo, 'fetch', '-q')
}

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'git-info-')))
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))
beforeEach(() => void (merged.head = null))

describe('gitInfo (real git)', () => {
  it('is null outside a repo, and before the first commit', async () => {
    mkdirSync(join(dir, 'plain'))
    expect(await gitInfo(join(dir, 'plain'))).toBeNull()
    expect(await gitInfo(join(dir, 'gone'))).toBeNull()
    execFileSync('git', ['init', '-q', join(dir, 'new')], { env: ENV })
    expect(await gitInfo(join(dir, 'new'))).toBeNull()
  })

  it('knows a clean main', async () => {
    const repo = clone('clean')
    expect(await gitInfo(repo)).toMatchObject({
      branch: 'main',
      changed: 0,
      unpushed: 0,
      behind: 0,
      ahead: 0,
      afterMerge: null,
      remoteUrl: join(dir, 'clean.git'),
      hasWorkflows: false
    })
  })

  it('counts each changed file once: edited, staged, renamed, untracked', async () => {
    const repo = clone('changes')
    const [a, b] = run(repo, 'ls-files').split('\n')
    writeFileSync(join(repo, a), 'other')
    run(repo, 'mv', b, 'renamed')
    writeFileSync(join(repo, 'staged'), 'x')
    run(repo, 'add', 'staged')
    writeFileSync(join(repo, 'with space'), 'x')
    mkdirSync(join(repo, 'folder'))
    writeFileSync(join(repo, 'folder', 'one'), 'x')
    writeFileSync(join(repo, 'folder', 'two'), 'x')
    expect((await gitInfo(repo))?.changed).toBe(5)
  })

  it('measures a feature branch against its upstream and main', async () => {
    const repo = clone('feature')
    run(repo, 'switch', '-qc', 'feature/a')
    commit(repo)
    expect(await gitInfo(repo)).toMatchObject({
      branch: 'feature/a',
      unpushed: 0,
      ahead: 1,
      behind: 0
    })
    run(repo, 'push', '-qu', 'origin', 'feature/a')
    commit(repo)
    expect(await gitInfo(repo)).toMatchObject({ unpushed: 1, ahead: 2 })
    // the local main counts for behind, not origin's
    fetched(repo)
    expect((await gitInfo(repo))?.behind).toBe(0)
    run(repo, 'branch', '-qf', 'main', 'origin/main')
    expect(await gitInfo(repo)).toMatchObject({ behind: 1, ahead: 2 })
    run(repo, 'branch', '-qD', 'main')
    fetched(repo)
    expect((await gitInfo(repo))?.behind).toBe(2)
  })

  it('measures develop against its own upstream', async () => {
    const repo = clone('trunk')
    run(repo, 'switch', '-qc', 'develop')
    commit(repo)
    run(repo, 'push', '-qu', 'origin', 'develop')
    commit(repo)
    expect(await gitInfo(repo)).toMatchObject({ branch: 'develop', unpushed: 1, ahead: 1 })
  })

  it('finds a main branch by another name', async () => {
    const repo = clone('master', 'master')
    run(repo, 'switch', '-qc', 'feature/a')
    commit(repo)
    expect(await gitInfo(repo)).toMatchObject({ ahead: 1, behind: 0 })
    run(repo, 'remote', 'set-head', 'origin', '-d')
    expect(await gitInfo(repo)).toMatchObject({ ahead: 1 })
  })

  it('reads a detached checkout, and one whose upstream is gone', async () => {
    const repo = clone('odd')
    run(repo, 'switch', '-qc', 'feature/a')
    commit(repo)
    run(repo, 'push', '-qu', 'origin', 'feature/a')
    run(repo, 'update-ref', '-d', 'refs/remotes/origin/feature/a')
    expect(await gitInfo(repo)).toMatchObject({ branch: 'feature/a', unpushed: 0, ahead: 1 })
    run(repo, 'switch', '-q', '--detach', 'main')
    commit(repo)
    expect(await gitInfo(repo)).toMatchObject({ branch: 'HEAD', unpushed: 0, ahead: 1 })
  })

  it('has no ahead without a remote', async () => {
    const repo = join(dir, 'local')
    execFileSync('git', ['init', '-q', '-b', 'main', repo], { env: ENV })
    commit(repo)
    expect(await gitInfo(repo)).toMatchObject({ remoteUrl: '', ahead: null, unpushed: 0 })
  })

  it('counts what came after the merge', async () => {
    const repo = clone('merged')
    run(repo, 'switch', '-qc', 'feature/a')
    merged.head = commit(repo)
    run(repo, 'remote', 'set-url', 'origin', 'https://github.com/a/b.git')
    expect((await gitInfo(repo))?.afterMerge).toBe(0)
    commit(repo)
    expect((await gitInfo(repo))?.afterMerge).toBe(1)
    merged.head = 'f'.repeat(40)
    expect((await gitInfo(repo))?.afterMerge).toBeNull()
  })

  it('carries the open pull request, and whether that is known yet', async () => {
    const repo = clone('pr')
    run(repo, 'remote', 'set-url', 'origin', 'https://github.com/a/b.git')
    open.pr = { url: 'https://github.com/a/b/pull/1', number: 1 }
    expect(await gitInfo(repo)).toMatchObject({
      pr: open.pr,
      prUrl: (open.pr as { url: string }).url,
      prKnown: true
    })
    Object.assign(open, { pr: null, known: false })
    expect(await gitInfo(repo)).toMatchObject({ pr: null, prUrl: null, prKnown: false })
    open.known = true
  })

  it('sees workflows, a new remote, and works from a subfolder or a worktree', async () => {
    const repo = clone('flows')
    mkdirSync(join(repo, '.github', 'workflows'), { recursive: true })
    writeFileSync(join(repo, '.github', 'workflows', 'ci.yml'), 'x')
    expect(await gitInfo(join(repo, '.github'))).toMatchObject({ hasWorkflows: true, changed: 1 })
    run(repo, 'remote', 'set-url', 'origin', '/elsewhere')
    expect((await gitInfo(repo))?.remoteUrl).toBe('/elsewhere')
    const tree = join(dir, 'flows.tree')
    run(repo, 'worktree', 'add', '-q', '-b', 'feature/b', tree)
    commit(tree)
    expect(await gitInfo(tree)).toMatchObject({ branch: 'feature/b', ahead: 1, changed: 0 })
  })
})
