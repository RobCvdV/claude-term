import { describe, expect, it } from 'vitest'
import { isChange, operation, refusal } from '../../resources/mcp-relay/hooks/allowed'

const ok = (tool: string, args: Record<string, unknown> = {}): boolean =>
  refusal('jira', tool, args) === null

describe('what the relay may do', () => {
  it('allows the lookups and the three changes', () => {
    expect(ok('searchJiraIssuesUsingJql', { jql: 'x' })).toBe(true)
    expect(ok('atlassianUserInfo')).toBe(true)
    expect(ok('executeRead', { name: 'listJiraIssueTransitions' })).toBe(true)
    expect(ok('executeRead', { name: 'listJiraIssueWorklogs' })).toBe(true)
    const inputs = { issueIdOrKey: 'A-1', timeSpent: '1h', started: 'x', comment: 'coding' }
    expect(ok('executeWrite', { name: 'addOrEditJiraIssueWorklog', inputs })).toBe(true)
    expect(ok('transitionJiraIssue', { issueIdOrKey: 'A-1', transition: { id: '5' } })).toBe(true)
    expect(ok('editJiraIssue', { issueIdOrKey: 'A-1', assignee: { id: 'me' } })).toBe(true)
  })

  it('refuses everything else', () => {
    expect(ok('executeDestructive', { name: 'deleteJiraIssue' })).toBe(false)
    expect(ok('executeWrite', { name: 'createJiraIssueLink' })).toBe(false)
    expect(ok('executeWrite')).toBe(false)
    expect(ok('executeRead', { name: 'getJiraEntityProperty' })).toBe(false)
    expect(ok('constructor')).toBe(false)
    expect(refusal('github', 'searchJiraIssuesUsingJql')).toMatch(/unknown service/)
  })

  it('refuses more than the change itself', () => {
    const inputs = { issueIdOrKey: 'A-1', timeSpent: '1h', worklogId: '7' }
    expect(ok('executeWrite', { name: 'addOrEditJiraIssueWorklog', inputs })).toBe(false)
    expect(ok('editJiraIssue', { issueIdOrKey: 'A-1', fields: [] })).toBe(false)
    expect(ok('transitionJiraIssue', { issueIdOrKey: 'A-1', fields: [] })).toBe(false)
  })

  it('names the operation and knows the changes', () => {
    expect(operation('executeWrite', { name: 'addOrEditJiraIssueWorklog' })).toBe(
      'addOrEditJiraIssueWorklog'
    )
    expect(operation('editJiraIssue', { name: 'x' })).toBe('editJiraIssue')
    expect(isChange('executeWrite')).toBe(true)
    expect(isChange('executeRead')).toBe(false)
  })
})
