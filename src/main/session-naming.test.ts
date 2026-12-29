import { describe, expect, it } from 'vitest'
import type { GitInfo, HookEvent, TabStatus } from '../shared/types'
import { SessionIndex } from './session-index'
import { cleanName, looksLikeBranchName, SessionNaming } from './session-naming'

const git = (branch: string, ticket?: { key: string; summary: string }): GitInfo =>
  ({
    branch,
    ticket: ticket ? { ...ticket, status: 'Active', category: 'progress', assignee: null } : null
  }) as GitInfo

function setup(): {
  naming: SessionNaming
  index: SessionIndex
  status: TabStatus
  observe: (patch?: Partial<TabStatus>) => void
  prompt: (title?: string, sessionId?: string) => Record<string, unknown> | null
  changed: string[]
} {
  const index = new SessionIndex(null)
  const changed: string[] = []
  const naming = new SessionNaming({ index, now: () => 1_000_000, changed: (t) => changed.push(t) })
  const status = {
    tabId: 't1',
    claudeActive: true,
    sessionId: 's1',
    cwd: '/dev/app',
    addedDirs: [],
    payload: {},
    git: null
  } as unknown as TabStatus
  const observe = (patch: Partial<TabStatus> = {}): void => {
    Object.assign(status, patch)
    naming.observe(status)
  }
  const prompt = (title?: string, sessionId = 's1'): Record<string, unknown> | null => {
    const evt: HookEvent = { hook_event_name: 'UserPromptSubmit', session_id: sessionId }
    if (title) evt.session_title = title
    const r = naming.hookReply(status, evt)
    return (r?.hookSpecificOutput as Record<string, unknown>) ?? null
  }
  return { naming, index, status, observe, prompt, changed }
}

describe('SessionNaming', () => {
  it('a moved session without a name keeps the title it had', () => {
    const { naming, index, status, observe } = setup()
    observe({ payload: { session_name: 'Ready signal' } as TabStatus['payload'] })
    naming.sessionMoved('t1', 's1', 's2')
    const next = new SessionNaming({ index, now: () => 1_000_000, changed: () => {} })
    next.observe({ ...status, sessionId: 's2', payload: null } as TabStatus)
    expect(next.display('t1')).toBe('Ready signal')
  })

  it('a name Claude Code did not get yet survives a restart of claude-term', () => {
    const { naming, index, status, observe } = setup()
    observe()
    naming.fromSession('t1', 's1', 'Planning race')
    const next = new SessionNaming({ index, now: () => 1_000_000, changed: () => {} })
    next.observe({ ...status, payload: { session_name: 'made-up-by-claude' } } as TabStatus)
    expect(next.display('t1')).toBe('Planning race')
    const reply = next.hookReply(status, { hook_event_name: 'UserPromptSubmit', session_id: 's1' })
    expect(reply?.hookSpecificOutput).toMatchObject({ sessionTitle: 'Planning race' })
    expect(index.get('s1')).toMatchObject({ name: 'Planning race', wanted: undefined })
  })

  it('keeps the name when the session moves to the background', () => {
    const { naming, index, status, observe } = setup()
    observe()
    naming.rename('t1', 'Planning race')
    naming.sessionMoved('t1', 's1', 's2')
    status.sessionId = 's2'
    observe()
    expect(naming.display('t1')).toBe('Planning race')
    expect(index.get('s1')).toBeNull()
    expect(index.get('s2')).toMatchObject({ manual: true, moved: true })
  })

  it('asks a new session to name its work at its first prompt', () => {
    const { observe, prompt } = setup()
    observe({ git: git('bugfix/MTX-1-race', { key: 'MTX-1', summary: 'Planning race' }) })
    const out = prompt()
    expect(out?.sessionTitle).toBeUndefined()
    expect(out?.additionalContext).toMatch(/name this session/)
    expect(out?.additionalContext).toMatch(/MTX-1 "Planning race"/)
  })

  it("hands the session's own name to Claude Code at the next prompt, and shows it at once", () => {
    const { naming, observe, prompt, index } = setup()
    observe()
    prompt()
    expect(naming.fromSession('t1', 's1', '"Planning race"')).toBe('Named "Planning race".')
    expect(naming.display('t1')).toBe('Planning race')
    expect(prompt()?.sessionTitle).toBe('Planning race')
    expect(index.get('s1')).toMatchObject({ name: 'Planning race', lastSet: 'Planning race' })
    // the next prompt only reminds it of its name
    const out = prompt('Planning race')
    expect(out?.sessionTitle).toBeUndefined()
    expect(out?.additionalContext).toMatch(/named "Planning race"\. Only if/)
  })

  it("takes a name set elsewhere as the developer's, and keeps it on a topic shift", () => {
    const { naming, observe, prompt, index } = setup()
    observe()
    prompt()
    naming.fromSession('t1', 's1', 'Planning race')
    prompt()
    expect(prompt('Chat outbox')?.additionalContext).toBeUndefined()
    expect(index.get('s1')).toMatchObject({
      name: 'Chat outbox',
      manual: true,
      aliases: ['Planning race']
    })
    expect(naming.fromSession('t1', 's1', 'Something else')).toMatch(/^Kept "Chat outbox"/)
  })

  it('notices a rename on the statusline before the next prompt', () => {
    const { naming, observe, prompt, index } = setup()
    observe()
    naming.fromSession('t1', 's1', 'Planning race')
    prompt()
    observe({ payload: { session_name: 'Planning race' } })
    observe({ payload: { session_name: 'Outbox (2)' } })
    expect(index.get('s1')).toMatchObject({ name: 'Outbox', manual: true })
    expect(naming.display('t1')).toBe('Outbox')
  })

  it('asks again when new work starts, even over a name the developer chose', () => {
    const { naming, observe, prompt } = setup()
    observe({ git: git('bugfix/MTX-1-race') })
    prompt('My name')
    observe({ git: git('feature/MTX-2-outbox') })
    expect(prompt('My name')?.additionalContext).toMatch(/moved on to new work/)
    expect(naming.fromSession('t1', 's1', 'Chat outbox')).toBe('Named "Chat outbox".')
  })

  it('asks on a branch switch without a ticket, unless the developer named it', () => {
    const a = setup()
    a.observe({ git: git('feat/board-times') })
    a.naming.fromSession('t1', 's1', 'Board times')
    a.prompt()
    a.observe({ git: git('feat/tidy-settings') })
    expect(a.prompt('Board times')?.additionalContext).toMatch(/branch changed/)

    const b = setup()
    b.observe({ git: git('feat/board-times') })
    b.prompt('Mine')
    b.observe({ git: git('feat/tidy-settings') })
    expect(b.prompt('Mine')?.additionalContext).toBeUndefined()
  })

  it('does not ask when the session goes back to main', () => {
    const { naming, observe, prompt } = setup()
    observe({ git: git('feat/board-times') })
    naming.fromSession('t1', 's1', 'Board times')
    prompt()
    observe({ git: git('main') })
    expect(prompt('Board times')?.additionalContext).toMatch(/Only if/)
  })

  it('renames a session the old launcher named after its branch', () => {
    const { observe, prompt, index } = setup()
    observe()
    expect(prompt('main (2)')?.additionalContext).toMatch(/name this session/)
    expect(index.get('s1')?.manual).toBe(false)
  })

  it('saves the naming note for a prompt the developer typed', () => {
    const { naming, status, observe, prompt } = setup()
    observe()
    const wake = naming.hookReply(status, {
      hook_event_name: 'UserPromptSubmit',
      session_id: 's1',
      source: 'loop_wakeup'
    })
    expect(wake).toBeNull()
    expect(prompt()?.additionalContext).toMatch(/name this session/)
  })

  it('ignores the hooks of a background agent started from the tab', () => {
    const { observe, prompt } = setup()
    observe()
    expect(prompt(undefined, 'agent-9')).toBeNull()
  })

  it('carries the name over a /clear', () => {
    const { naming, status, observe, prompt, index } = setup()
    observe()
    naming.fromSession('t1', 's1', 'Planning race')
    prompt()
    const r = naming.hookReply(status, {
      hook_event_name: 'SessionStart',
      session_id: 's2',
      source: 'clear'
    })
    expect(r).toEqual({
      hookSpecificOutput: { hookEventName: 'SessionStart', sessionTitle: 'Planning race' }
    })
    expect(index.get('s2')).toMatchObject({ name: 'Planning race', lastSet: 'Planning race' })
  })

  it("renames from the tab bar as the developer's choice", () => {
    const { naming, observe, prompt, index, changed } = setup()
    observe()
    expect(naming.rename('t1', ' Outbox ')).toBe(true)
    expect(changed).toContain('t1')
    expect(prompt()?.sessionTitle).toBe('Outbox')
    expect(index.get('s1')).toMatchObject({ name: 'Outbox', manual: true })
  })

  it('has no name for a plain terminal', () => {
    const { naming, observe } = setup()
    observe({ claudeActive: false })
    expect(naming.display('t1')).toBeNull()
    expect(naming.rename('t1', 'x')).toBe(false)
  })
})

describe('cleanName', () => {
  it('makes one tidy line of it', () => {
    expect(cleanName('  "Chat\n propagation" ')).toBe('Chat propagation')
    expect(cleanName('   ')).toBeNull()
    expect(cleanName('x'.repeat(80))?.length).toBe(60)
  })
})

describe('looksLikeBranchName', () => {
  it('knows the names the old launcher gave', () => {
    expect(looksLikeBranchName('bug/MTX-1-race')).toBe(true)
    expect(looksLikeBranchName('master (2)')).toBe(true)
    expect(looksLikeBranchName('Planning race')).toBe(false)
  })
})
