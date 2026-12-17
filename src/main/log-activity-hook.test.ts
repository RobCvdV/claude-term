import { spawnSync } from 'child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const SCRIPT = join(__dirname, '../../resources/log-activity.sh')
const hasJq = spawnSync('jq', ['--version']).status === 0

describe.skipIf(!hasJq)('log-activity.sh', () => {
  let home: string
  let repo: string
  let wt: string

  beforeAll(() => {
    home = mkdtempSync(join(tmpdir(), 'ct-hook-'))
    repo = join(home, 'repo')
    wt = join(home, 'wt')
    mkdirSync(join(repo, '.git', 'worktrees', 'w'), { recursive: true })
    mkdirSync(wt)
    writeFileSync(join(repo, '.git', 'HEAD'), 'ref: refs/heads/master\n')
    writeFileSync(join(repo, '.git', 'worktrees', 'w', 'HEAD'), 'ref: refs/heads/bugfix/MTX-34-y\n')
    writeFileSync(join(wt, '.git'), `gitdir: ${join(repo, '.git', 'worktrees', 'w')}\n`)
    mkdirSync(join(home, '.ai-commander', 'sessions'), { recursive: true })
    writeFileSync(
      join(home, '.ai-commander', 'sessions', 's1.json'),
      JSON.stringify({ tickets: [{ key: 'MTX-1', detached: 'x' }, { key: 'MTX-2' }] })
    )
  })
  afterAll(() => rmSync(home, { recursive: true, force: true }))

  /** Run the hook on one input and return the beat it appended. */
  const beat = (input: object | string): Record<string, unknown> | null => {
    const dir = join(home, '.claude', 'activity-hours')
    const before = lines(dir)
    const res = spawnSync('bash', [SCRIPT], {
      input: typeof input === 'string' ? input : JSON.stringify(input),
      env: { PATH: process.env.PATH, HOME: home }
    })
    expect(res.status).toBe(0)
    const after = lines(dir)
    return after.length > before.length ? JSON.parse(after[after.length - 1]) : null
  }
  const lines = (dir: string): string[] => {
    try {
      return readdirSync(dir)
        .sort()
        .flatMap((f) => readFileSync(join(dir, f), 'utf8').split('\n').filter(Boolean))
    } catch {
      return []
    }
  }
  const tool = (name: string, toolInput: object, response?: unknown, extra = {}): object => ({
    hook_event_name: 'PostToolUse',
    cwd: repo,
    session_id: 's1',
    tool_name: name,
    tool_input: toolInput,
    tool_response: response,
    ...extra
  })

  it('logs the repo and branch a tool worked in, a worktree included', () => {
    const b = beat(tool('Edit', { file_path: join(wt, 'src', 'a.ts') }))
    expect(b).toMatchObject({ event: 'PostToolUse', cwd: repo, dir: wt, branch: 'bugfix/MTX-34-y' })
    expect(typeof b!.ts).toBe('number')
  })

  it('falls back to the session folder when the tool names none', () => {
    const b = beat(tool('WebFetch', { url: 'https://x' }))
    expect(b).toMatchObject({ branch: 'master' })
    expect(b!.dir).toBeUndefined()
  })

  it('ignores a target outside any repo', () => {
    const b = beat(tool('Write', { file_path: join(home, 'scratch', 'notes.md') }))
    expect(b).toMatchObject({ branch: 'master' })
    expect(b!.dir).toBeUndefined()
  })

  it('follows cd and git -C in a Bash command, and logs the subagent', () => {
    expect(
      beat(tool('Bash', { command: `cd '${wt}' && npm test` }, {}, { agent_id: 'ag1' }))
    ).toMatchObject({ dir: wt, branch: 'bugfix/MTX-34-y', agent: 'ag1' })
    expect(beat(tool('Bash', { command: `git -C "${wt}" status` }))).toMatchObject({ dir: wt })
  })

  it('takes ticket keys from Jira, PR and git calls, acting or only looking', () => {
    expect(
      beat(tool('mcp__claude_ai_Atlassian__addCommentToJiraIssue', { issueIdOrKey: 'MTX-77' }))
    ).toMatchObject({ refs: ['MTX-77'], kind: 'act' })
    expect(
      beat(tool('mcp__claude_ai_Atlassian__getJiraIssue', { issueIdOrKey: 'MTX-78' }))
    ).toMatchObject({ refs: ['MTX-78'], kind: 'turn' })
    expect(
      beat(
        tool('mcp__plugin_bitbucket-pull-requests_bitbucket-mcp__get_pull_request', { pr_id: 5 }, [
          { type: 'text', text: '[MTX-55] Fix, from bugfix/MTX-55-z' }
        ])
      )
    ).toMatchObject({ refs: ['MTX-55'], kind: 'turn' })
    expect(
      beat(tool('Bash', { command: 'git push -u origin feature/MTX-56-a' }, { stdout: '' }))
    ).toMatchObject({ refs: ['MTX-56'], kind: 'act' })
    // a search names many tickets: no reference
    expect(
      beat(tool('mcp__claude_ai_Atlassian__searchJiraIssuesUsingJql', { jql: 'key = MTX-9' }))!.refs
    ).toBeUndefined()
  })

  it('takes keys from a prompt for the turn, and the tracked tickets', () => {
    const b = beat({
      hook_event_name: 'UserPromptSubmit',
      cwd: repo,
      session_id: 's1',
      prompt: 'look at MTX-3 "quoted"\tand a tab'
    })
    expect(b).toMatchObject({ refs: ['MTX-3'], kind: 'turn', tracked: ['MTX-2'], left: ['MTX-1'] })
  })

  it('never reads a tracker file outside the sessions folder', () => {
    const b = beat({ hook_event_name: 'Stop', cwd: repo, session_id: '../s1' })
    expect(b!.tracked).toBeUndefined()
  })

  it('writes nothing for input it cannot read', () => {
    expect(beat('not json')).toBeNull()
  })
})
