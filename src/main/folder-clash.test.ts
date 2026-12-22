import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TabStatus } from '../shared/types'
import {
  CLAIM_QUIET_MS,
  FolderGuard,
  mergeReplies,
  overlaps,
  writingFolders,
  type ClashChoice,
  type GuardDeps
} from './folder-clash'

const HOME = '/Users/me'
const NESTED_WORKTREE = `${HOME}/Dev/app/.claude/worktrees/x`

const tab = (tabId: string, over: Partial<TabStatus> = {}): TabStatus =>
  ({
    tabId,
    claudeActive: true,
    activity: 'idle',
    sessionId: `s-${tabId}`,
    cwd: `${HOME}/Dev/app`,
    addedDirs: [],
    payload: null,
    ...over
  }) as unknown as TabStatus

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- inferred fixture
function setup(choice: ClashChoice = 'later', settings: Record<string, string[]> = {}) {
  const tabs = new Map<string, TabStatus>()
  const readOnly = new Set<string>()
  const deps: GuardDeps = {
    snapshots: () => [...tabs.values()],
    snapshot: (id) => tabs.get(id) ?? null,
    isReadOnly: (id) => readOnly.has(id),
    setReadOnly: (id, on) => void (on ? readOnly.add(id) : readOnly.delete(id)),
    name: (id) => `name ${id}`,
    fromSettings: (cwd) => settings[cwd] ?? [],
    isCheckout: (dir) => dir === NESTED_WORKTREE,
    isClean: vi.fn(() => true),
    setOf: () => null,
    home: HOME,
    ask: vi.fn(async () => choice),
    goto: vi.fn(),
    endSession: vi.fn(),
    moveToWorktree: vi.fn(async () => 'worktree note'),
    changed: vi.fn()
  }
  const guard = new FolderGuard(deps)
  const put = (s: TabStatus): void => {
    tabs.set(s.tabId, s)
    guard.observe(s)
  }
  const startIn = (s: TabStatus): void => {
    tabs.set(s.tabId, { ...s, sessionId: null })
    guard.onHook(s.tabId, { hook_event_name: 'SessionStart', session_id: s.sessionId!, cwd: s.cwd })
    tabs.set(s.tabId, s)
  }
  const prompt = (
    tabId: string,
    extra: Record<string, unknown> = {}
  ): Record<string, unknown> | null =>
    guard.hookReply(tabId, {
      hook_event_name: 'UserPromptSubmit',
      session_id: tabs.get(tabId)?.sessionId ?? undefined,
      ...extra
    })
  const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0))
  return { guard, deps, tabs, readOnly, put, startIn, prompt, settle }
}

describe('overlaps', () => {
  it('matches a folder, and one inside the other', () => {
    expect(overlaps('/a/app', '/a/app/', HOME)).toBe(true)
    expect(overlaps('/a/app', '/a/app/src', HOME)).toBe(true)
    expect(overlaps('/a/app', '/a/app-2', HOME)).toBe(false)
  })

  it('never counts home or / as holding everything', () => {
    expect(overlaps(HOME, `${HOME}/Dev/app`, HOME)).toBe(false)
    expect(overlaps('/', '/a', HOME)).toBe(false)
    expect(overlaps(HOME, `${HOME}/`, HOME)).toBe(true)
  })
})

describe('writingFolders', () => {
  it("leaves out the settings' extra folders", () => {
    const s = tab('a', { addedDirs: ['/lib', '/shared'] })
    expect(writingFolders(s, () => ['/shared'])).toEqual([`${HOME}/Dev/app`, '/lib'])
  })
})

describe('FolderGuard', () => {
  it('blocks a second session starting in a folder another one writes in', async () => {
    const g = setup()
    g.put(tab('a'))
    g.startIn(tab('b'))
    await g.settle()
    expect(g.guard.clash('b')).toEqual({ tabId: 'a', name: 'name a', folder: `${HOME}/Dev/app` })
    expect(g.deps.ask).toHaveBeenCalledWith('b', expect.objectContaining({ tabId: 'a' }), 'start')
    expect(g.prompt('b')).toMatchObject({ decision: 'block' })
    expect(g.guard.clash('a')).toBeNull()
  })

  it('lets a session in another folder or worktree be', () => {
    const g = setup()
    g.put(tab('a'))
    g.startIn(tab('b', { cwd: `${HOME}/Dev/.worktrees/app/x` }))
    g.startIn(tab('c', { cwd: NESTED_WORKTREE }))
    expect(g.guard.clash('b')).toBeNull()
    expect(g.guard.clash('c')).toBeNull()
  })

  it("knows the tab's session before the statusline does", async () => {
    const g = setup()
    g.put(tab('a'))
    // the statusline hasn't reported the new session; the snapshot still has an old id
    g.startIn(tab('b'))
    g.tabs.set('b', tab('b', { sessionId: 'old' }))
    await g.settle()
    expect(
      g.guard.hookReply('b', { hook_event_name: 'UserPromptSubmit', session_id: 's-b' })
    ).toMatchObject({ decision: 'block' })
  })

  it('a read-only start gets its note on the very first prompt', () => {
    const g = setup()
    g.put(tab('a'))
    g.guard.opened('b', { readOnly: true })
    g.startIn(tab('b'))
    g.tabs.set('b', tab('b', { sessionId: null }))
    expect(g.guard.readOnly('b')).toBe(true)
    const reply = g.guard.hookReply('b', {
      hook_event_name: 'UserPromptSubmit',
      session_id: 's-b'
    }) as { hookSpecificOutput: { additionalContext: string } }
    expect(reply.hookSpecificOutput.additionalContext).toMatch(/read-only/)
  })

  it('read-only: the session goes on, told to change nothing', async () => {
    const g = setup('readOnly')
    g.put(tab('a'))
    g.startIn(tab('b'))
    await g.settle()
    expect(g.readOnly.has('s-b')).toBe(true)
    expect(g.guard.clash('b')).toBeNull()
    const reply = g.prompt('b') as { hookSpecificOutput: { additionalContext: string } }
    expect(reply.hookSpecificOutput.additionalContext).toMatch(/read-only/)
    // a read-only session holds nothing: a third may start
    g.put(tab('a', { claudeActive: false }))
    g.startIn(tab('c'))
    expect(g.guard.clash('c')).toBeNull()
  })

  it('read-only allows Manual mode only', async () => {
    const g = setup('readOnly')
    g.put(tab('a'))
    g.startIn(tab('b'))
    await g.settle()
    expect(g.prompt('b', { permission_mode: 'acceptEdits' })).toMatchObject({ decision: 'block' })
    expect(g.prompt('b', { permission_mode: 'plan' })).toMatchObject({ decision: 'block' })
    expect(g.prompt('b', { permission_mode: 'default' })).not.toHaveProperty('decision')
    // a prompt without the mode goes by the last one a hook reported
    g.guard.onHook('b', {
      hook_event_name: 'PostToolUse',
      session_id: 's-b',
      permission_mode: 'auto'
    })
    expect(g.prompt('b')).toMatchObject({ decision: 'block' })
    // a writing session may use any mode
    expect(g.prompt('a', { permission_mode: 'bypassPermissions' })).toBeNull()
  })

  it("a read-only session's file edits always ask", async () => {
    const g = setup('readOnly')
    g.put(tab('a'))
    g.startIn(tab('b'))
    await g.settle()
    const edit = (tabId: string, file: string): Record<string, unknown> | null =>
      g.guard.hookReply(tabId, {
        hook_event_name: 'PreToolUse',
        session_id: `s-${tabId}`,
        tool_name: 'Edit',
        tool_input: { file_path: file }
      })
    expect(edit('b', '/anywhere/x.ts')).toMatchObject({
      hookSpecificOutput: { permissionDecision: 'ask' }
    })
    expect(edit('a', `${HOME}/Dev/app/x.ts`)).toBeNull()
  })

  it('an edit in a folder used read-only asks, one elsewhere does not', async () => {
    const g = setup('readOnly')
    g.put(tab('a'))
    g.startIn(tab('b', { cwd: '/other' }))
    g.put(tab('b', { cwd: '/other', addedDirs: [`${HOME}/Dev/app`] }))
    await g.settle()
    const edit = (file: string): Record<string, unknown> | null =>
      g.guard.hookReply('b', {
        hook_event_name: 'PreToolUse',
        session_id: 's-b',
        tool_name: 'Write',
        tool_input: { file_path: file }
      })
    expect(edit(`${HOME}/Dev/app/src/x.ts`)).toMatchObject({
      hookSpecificOutput: { permissionDecision: 'ask' }
    })
    expect(edit('/other/x.ts')).toBeNull()
  })

  it('go to: shows the holder and ends the second session', async () => {
    const g = setup('goto')
    g.put(tab('a'))
    g.startIn(tab('b'))
    await g.settle()
    expect(g.deps.goto).toHaveBeenCalledWith('a')
    expect(g.deps.endSession).toHaveBeenCalledWith('b')
    expect(g.guard.clash('b')).toBeNull()
  })

  it('new worktree: moves the session and hands it a note', async () => {
    const g = setup('worktree')
    g.put(tab('a'))
    g.startIn(tab('b'))
    await g.settle()
    expect(g.deps.moveToWorktree).toHaveBeenCalledWith('b', `${HOME}/Dev/app`, 's-b')
    const reply = g.prompt('b') as { hookSpecificOutput: { additionalContext: string } }
    expect(reply.hookSpecificOutput.additionalContext).toBe('worktree note')
    expect(g.prompt('b')).toBeNull()
  })

  it('lets the blocked session go when the holder ends', async () => {
    const g = setup()
    g.put(tab('a'))
    g.startIn(tab('b'))
    await g.settle()
    g.put(tab('a', { claudeActive: false }))
    expect(g.guard.clash('b')).toBeNull()
    expect(g.prompt('b')).toBeNull()
  })

  it('asks again when a blocked prompt arrives, once at a time', async () => {
    const g = setup()
    g.put(tab('a'))
    g.startIn(tab('b'))
    await g.settle()
    g.prompt('b')
    g.prompt('b')
    await g.settle()
    expect(g.deps.ask).toHaveBeenCalledTimes(2)
  })

  it('never asks about a restored tab', () => {
    const g = setup()
    g.put(tab('a'))
    g.guard.opened('b', { restored: true })
    g.startIn(tab('b'))
    expect(g.guard.clash('b')).toBeNull()
    expect(g.deps.ask).not.toHaveBeenCalled()
  })

  it('a read-only start chosen up front marks the session', () => {
    const g = setup()
    g.put(tab('a'))
    g.guard.opened('b', { readOnly: true })
    g.put(tab('b', { claudeActive: false, sessionId: null }))
    g.startIn(tab('b'))
    expect(g.readOnly.has('s-b')).toBe(true)
    expect(g.guard.clash('b')).toBeNull()
  })

  it('a read-only session resumed in a free folder may write again', () => {
    const g = setup()
    g.readOnly.add('s-b')
    g.startIn(tab('b'))
    expect(g.readOnly.has('s-b')).toBe(false)
    const reply = g.prompt('b') as { hookSpecificOutput: { additionalContext: string } }
    expect(reply.hookSpecificOutput.additionalContext).toMatch(/no longer read-only/)
  })

  it('a read-only session resumed beside a writer stays read-only, unasked', () => {
    const g = setup()
    g.put(tab('a'))
    g.readOnly.add('s-b')
    g.startIn(tab('b'))
    expect(g.readOnly.has('s-b')).toBe(true)
    expect(g.guard.clash('b')).toBeNull()
    expect(g.deps.ask).not.toHaveBeenCalled()
  })

  it('/clear in the same tab is no second session', () => {
    const g = setup()
    g.put(tab('a'))
    g.startIn(tab('b', { cwd: '/elsewhere' }))
    g.put(tab('b', { cwd: '/elsewhere' }))
    g.guard.onHook('b', {
      hook_event_name: 'SessionStart',
      session_id: 's-b2',
      cwd: `${HOME}/Dev/app`
    })
    expect(g.guard.clash('b')).toBeNull()
  })

  it('/clear keeps a read-only session read-only', () => {
    const g = setup('readOnly')
    g.readOnly.add('s-b')
    g.put(tab('a'))
    g.startIn(tab('b'))
    g.guard.onHook('b', { hook_event_name: 'SessionStart', session_id: 's-b2', source: 'clear' })
    expect(g.readOnly.has('s-b2')).toBe(true)
  })

  it("blocks an /add-dir of another session's folder, without a worktree offer", async () => {
    const g = setup()
    g.put(tab('a'))
    g.startIn(tab('b', { cwd: '/other' }))
    g.put(tab('b', { cwd: '/other' }))
    g.put(tab('b', { cwd: '/other', addedDirs: [`${HOME}/Dev/app/src`] }))
    await g.settle()
    expect(g.guard.clash('b')?.folder).toBe(`${HOME}/Dev/app/src`)
    expect(g.deps.ask).toHaveBeenCalledWith('b', expect.anything(), 'folder')
  })

  it('an /add-dir clash used read-only goes on without ending the session', async () => {
    const g = setup('readOnly')
    g.put(tab('a'))
    g.startIn(tab('b', { cwd: '/other' }))
    g.put(tab('b', { cwd: '/other', addedDirs: [`${HOME}/Dev/app`] }))
    await g.settle()
    expect(g.deps.endSession).not.toHaveBeenCalled()
    expect(g.guard.clash('b')).toBeNull()
    expect(g.readOnly.has('s-b')).toBe(false)
    const reply = g.prompt('b') as { hookSpecificOutput: { additionalContext: string } }
    expect(reply.hookSpecificOutput.additionalContext).toMatch(/change no files in it/)
    // it still holds its own folder
    g.startIn(tab('c', { cwd: '/other' }))
    expect(g.guard.clash('c')?.tabId).toBe('b')
    // and doesn't hold the one it reads
    g.put(tab('a', { claudeActive: false }))
    g.startIn(tab('d'))
    expect(g.guard.clash('d')).toBeNull()
  })

  it('dropping the folder again lets the session go', async () => {
    const g = setup()
    g.put(tab('a'))
    g.startIn(tab('b', { cwd: '/other' }))
    g.put(tab('b', { cwd: '/other', addedDirs: [`${HOME}/Dev/app`] }))
    await g.settle()
    g.put(tab('b', { cwd: '/other', addedDirs: [] }))
    expect(g.guard.clash('b')).toBeNull()
  })

  it('ignores folders both get from their settings', () => {
    const g = setup('later', { '/x': ['/shared'], '/y': ['/shared'] })
    g.put(tab('a', { cwd: '/x', addedDirs: ['/shared'] }))
    g.startIn(tab('b', { cwd: '/y', addedDirs: ['/shared'] }))
    expect(g.guard.clash('b')).toBeNull()
  })

  it("leaves a background agent's prompts on the tab alone", async () => {
    const g = setup()
    g.put(tab('a'))
    g.startIn(tab('b'))
    await g.settle()
    expect(g.prompt('b', { session_id: 'bg-agent' })).toBeNull()
  })

  it('holderFor tells an assistant who holds a folder', () => {
    const g = setup()
    g.put(tab('a'))
    expect(g.guard.holderFor([`${HOME}/Dev/app`])?.name).toBe('name a')
    expect(g.guard.holderFor(['/nowhere'])).toBeNull()
  })
})

describe('writing in a folder both get from their settings', () => {
  const LIB = `${HOME}/Dev/lib`
  const A = `${HOME}/Dev/app-a`
  const B = `${HOME}/Dev/app-b`

  // eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- inferred fixture
  function two() {
    const w = setup('later', { [A]: [LIB], [B]: [LIB] })
    w.deps.isCheckout = (dir) => [LIB, A, B, `${LIB}-2`, `${HOME}/.ledger`].includes(dir)
    w.startIn(tab('a', { cwd: A, addedDirs: [LIB] }))
    w.startIn(tab('b', { cwd: B, addedDirs: [LIB] }))
    const bash = (tabId: string, command: string, session_id = `s-${tabId}`): unknown =>
      w.guard.hookReply(tabId, {
        hook_event_name: 'PreToolUse',
        session_id,
        cwd: w.tabs.get(tabId)!.cwd,
        tool_name: 'Bash',
        tool_input: { command }
      })
    const edit = (tabId: string, file_path: string): unknown =>
      w.guard.hookReply(tabId, {
        hook_event_name: 'PreToolUse',
        session_id: `s-${tabId}`,
        tool_name: 'Edit',
        tool_input: { file_path }
      })
    return { ...w, bash, edit }
  }
  const asks = {
    hookSpecificOutput: {
      permissionDecision: 'ask',
      permissionDecisionReason: expect.stringContaining(`"name a" writes in ${LIB}.`)
    }
  }

  it('is the first one to write there; the other one reads on, and asks to write', () => {
    const w = two()
    expect(w.bash('b', `cat ${LIB}/x.ts`)).toBeNull()
    expect(w.edit('a', `${LIB}/src/x.ts`)).toBeNull()
    expect(w.bash('a', `git -C ${LIB} commit -am x`)).toBeNull()
    expect(w.edit('b', `${LIB}/other.ts`)).toMatchObject(asks)
    expect(w.bash('b', 'cd ../lib && git pull')).toMatchObject(asks)
    expect(w.bash('b', 'cd ../lib && git status')).toBeNull()
    expect(w.bash('b', 'git -C ../lib worktree add ../lib-2 && touch ../lib-2/x')).toBeNull()
    expect(w.deps.ask).not.toHaveBeenCalled()
  })

  describe('once the first one has been quiet there', () => {
    afterEach(() => void vi.useRealTimers())

    it('is free again, unless it left work behind', () => {
      vi.useFakeTimers()
      const w = two()
      w.edit('a', `${LIB}/x.ts`)
      vi.advanceTimersByTime(CLAIM_QUIET_MS - 1)
      expect(w.edit('b', `${LIB}/x.ts`)).toMatchObject(asks)
      expect(w.deps.isClean).not.toHaveBeenCalled()

      vi.mocked(w.deps.isClean).mockReturnValue(false)
      vi.advanceTimersByTime(1)
      expect(w.edit('b', `${LIB}/x.ts`)).toMatchObject(asks)
      expect(w.edit('b', `${LIB}/x.ts`)).toMatchObject(asks)
      expect(w.deps.isClean).toHaveBeenCalledTimes(1)

      vi.mocked(w.deps.isClean).mockReturnValue(true)
      vi.advanceTimersByTime(CLAIM_QUIET_MS)
      expect(w.edit('b', `${LIB}/x.ts`)).toBeNull()
      expect(w.edit('a', `${LIB}/x.ts`)).toMatchObject({
        hookSpecificOutput: { permissionDecision: 'ask' }
      })
    })
  })

  it("asks for a background agent's writes too", () => {
    const w = two()
    w.edit('a', `${LIB}/x.ts`)
    expect(w.bash('b', 'cd ../lib && git pull', 's-agent')).toMatchObject(asks)
  })

  it('is free again when the first one ends or starts over', () => {
    const w = two()
    w.edit('a', `${LIB}/x.ts`)
    w.put(tab('a', { cwd: A, claudeActive: false }))
    expect(w.edit('b', `${LIB}/x.ts`)).toBeNull()

    const v = two()
    v.edit('a', `${LIB}/x.ts`)
    v.guard.onHook('a', { hook_event_name: 'SessionStart', session_id: 's-new', source: 'clear' })
    expect(v.edit('b', `${LIB}/x.ts`)).toBeNull()
  })

  it('asks where a tab has it as its own folder, and stops one starting where it writes', async () => {
    const w = two()
    w.edit('a', `${LIB}/x.ts`)
    w.startIn(tab('c', { cwd: LIB }))
    await w.settle()
    expect(w.guard.clash('c')?.tabId).toBe('a')

    const v = two()
    v.startIn(tab('c', { cwd: LIB }))
    expect(v.edit('a', `${LIB}/x.ts`)).toMatchObject({
      hookSpecificOutput: { permissionDecision: 'ask' }
    })
  })

  it("never asks about its own folder, nor claims a tool's or what is no checkout", () => {
    const w = two()
    w.guard.opened('r', { restored: true })
    w.startIn(tab('r', { cwd: A }))
    expect(w.edit('r', `${A}/x.ts`)).toBeNull()
    expect(w.edit('a', `${HOME}/.claude/x.md`)).toBeNull()
    expect(w.edit('b', `${HOME}/.claude/x.md`)).toBeNull()
    expect(w.bash('a', 'cd ~/.ledger && git commit -am x')).toBeNull()
    expect(w.bash('b', 'cd ~/.ledger && git commit -am x')).toBeNull()
  })

  it("a read-only session's writing commands ask as well", () => {
    const w = two()
    w.readOnly.add('s-b')
    expect(w.bash('b', 'git commit -am x')).toMatchObject({
      hookSpecificOutput: { permissionDecision: 'ask' }
    })
    expect(w.bash('b', 'git status')).toBeNull()
  })
})

describe('a session in a worktree set', () => {
  const SET = `${HOME}/Dev/.worktrees/app-2`
  const LIB = `${HOME}/Dev/lib`

  it('works in its own copies, and asks before it touches an original', () => {
    const w = setup()
    w.deps.isCheckout = (dir) => [LIB, `${SET}/app`, `${SET}/lib`].includes(dir)
    w.deps.setOf = (dir) =>
      dir.startsWith(SET)
        ? { dir: SET, main: `${SET}/app`, copies: [{ path: `${SET}/lib`, original: LIB }] }
        : null
    w.startIn(tab('a', { cwd: `${SET}/app`, addedDirs: [`${SET}/lib`] }))
    w.startIn(tab('b', { cwd: `${HOME}/Dev/app` }))
    const write = (tabId: string, command: string): unknown =>
      w.guard.hookReply(tabId, {
        hook_event_name: 'PreToolUse',
        session_id: `s-${tabId}`,
        cwd: w.tabs.get(tabId)!.cwd,
        tool_name: 'Bash',
        tool_input: { command }
      })
    expect(write('a', 'touch ../lib/x && git -C ../lib commit -am x')).toBeNull()
    expect(write('a', `cat ${LIB}/x`)).toBeNull()
    expect(write('a', `touch ${LIB}/x`)).toMatchObject({
      hookSpecificOutput: {
        permissionDecision: 'ask',
        permissionDecisionReason: `claude-term: ${LIB} is shared; this session has its own copy in ${SET}/lib.`
      }
    })
    expect(write('b', `touch ${SET}/lib/x`)).toMatchObject({
      hookSpecificOutput: { permissionDecision: 'ask' }
    })
    const event = (tabId: string, hook_event_name: string): unknown =>
      w.guard.hookReply(tabId, { hook_event_name, session_id: `s-${tabId}` })
    const told = {
      hookSpecificOutput: { additionalContext: expect.stringContaining(`${SET}/lib (not ${LIB})`) }
    }
    expect(event('a', 'UserPromptSubmit')).toMatchObject(told)
    expect(event('a', 'UserPromptSubmit')).toBeNull()
    // compacted: told again
    expect(event('a', 'SessionStart')).toBeNull()
    expect(event('a', 'UserPromptSubmit')).toMatchObject(told)
    expect(event('b', 'UserPromptSubmit')).toBeNull()
  })
})

describe('mergeReplies', () => {
  it('a block wins and the naming is not asked', () => {
    const naming = vi.fn(() => ({ hookSpecificOutput: { sessionTitle: 'x' } }))
    expect(mergeReplies({ decision: 'block', reason: 'r' }, naming)).toEqual({
      decision: 'block',
      reason: 'r'
    })
    expect(naming).not.toHaveBeenCalled()
  })

  it('notes add up, the name is kept', () => {
    const guard = {
      hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: 'a' }
    }
    const named = {
      hookSpecificOutput: {
        hookEventName: 'UserPromptSubmit',
        sessionTitle: 'T',
        additionalContext: 'b'
      }
    }
    expect(mergeReplies(guard, () => named)).toEqual({
      hookSpecificOutput: {
        hookEventName: 'UserPromptSubmit',
        sessionTitle: 'T',
        additionalContext: 'a\n\nb'
      }
    })
  })
})
