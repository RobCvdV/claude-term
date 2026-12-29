import { describe, expect, it } from 'vitest'
import type { GitInfo, HookEvent, TabStatus } from '../shared/types'
import { mergeNote, mergesIn, OwnMerges, sessionOfBranch } from './merge-news'

const bash = (command: string, hook_event_name = 'PostToolUse'): HookEvent => ({
  hook_event_name,
  tool_name: 'Bash',
  tool_input: { command }
})

describe('mergeNote', () => {
  it('says which PR, by whom and into what', () => {
    const note = mergeNote({ number: 203, url: 'https://bb/203', by: 'Ann', into: 'develop' })
    expect(note).toContain('PR #203 was merged into develop by Ann: https://bb/203')
  })

  it('does without what is not known', () => {
    expect(mergeNote({ number: 7, url: 'u', at: 'nonsense' })).toContain('PR #7 was merged: u')
  })
})

describe('sessionOfBranch', () => {
  const git = { remoteUrl: 'r', branch: 'b' } as GitInfo
  const other = { remoteUrl: 'r2', branch: 'main' } as GitInfo
  const tab = (tabId: string, s: Partial<TabStatus>): TabStatus =>
    ({ tabId, claudeActive: true, sessionId: tabId, git: other, extraRepos: [], ...s }) as TabStatus
  const extra = { extraRepos: [{ root: '/x', git }] } as unknown as Partial<TabStatus>
  const nobody = (): null => null

  it('takes the session whose own folder it is', () => {
    expect(sessionOfBranch('r#b', [tab('1', extra), tab('2', { git })], nobody)).toBe('2')
  })

  it('leaves out ended, read-only and blocked sessions', () => {
    const tabs = [
      tab('1', { git, claudeActive: false }),
      tab('2', { git, readOnly: true }),
      tab('3', { git, folderClash: { name: 'n', folder: 'f' } })
    ]
    expect(sessionOfBranch('r#b', tabs, nobody)).toBeNull()
  })

  it('takes the writer of an extra folder several sessions have', () => {
    const tabs = [tab('1', extra), tab('2', extra)]
    expect(sessionOfBranch('r#b', tabs, () => '2')).toBe('2')
    expect(sessionOfBranch('r#b', tabs, nobody)).toBeNull()
    expect(sessionOfBranch('r#b', [tabs[0]], nobody)).toBe('1')
  })
})

describe('mergesIn', () => {
  it.each([
    ['gh pr merge 183 --merge --delete-branch', [183]],
    ['cd x && gh pr merge https://github.com/a/b/pull/12 --squash', [12]],
    ['gh pr merge --squash; gh run watch 99', [null]],
    ['gh pr merge 5 --auto', []],
    ['git commit -m "docs: gh pr merge 5"', []],
    ['curl -X POST https://api.bitbucket.org/2.0/repositories/a/b/pullrequests/203/merge', [203]],
    ['python3 -c "post(f\'/pullrequests/{n}/merge\')"', [null]],
    ['curl .../pullrequests/203?fields=merge_commit', []]
  ])('%s', (command, expected) => {
    expect(mergesIn(bash(command))).toEqual(expected)
  })

  it('knows the merge tools of MCP servers', () => {
    const evt = { tool_name: 'mcp__github__merge_pull_request', tool_input: { pull_number: 4 } }
    expect(mergesIn(evt)).toEqual([4])
    expect(mergesIn({ tool_name: 'mcp__bb__get_pull_request', tool_input: { pr_id: 4 } })).toEqual(
      []
    )
  })
})

describe('OwnMerges', () => {
  it('knows a merge the session made, for a while', () => {
    let now = 0
    const own = new OwnMerges(() => now)
    own.onHook('1', bash('gh pr merge 5'))
    expect([own.has('1', 5), own.has('1', 6), own.has('2', 5)]).toEqual([true, false, false])
    now = 11 * 60_000
    expect(own.has('1', 5)).toBe(false)
  })

  it('counts a running call, but not one that was refused or waits for permission', () => {
    const own = new OwnMerges()
    own.onHook('1', bash('gh pr merge 5 && gh run watch', 'PreToolUse'))
    expect(own.has('1', 5)).toBe(true)
    own.onHook('1', { hook_event_name: 'PermissionRequest' })
    expect(own.has('1', 5)).toBe(false)
  })
})
