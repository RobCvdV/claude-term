import { describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  completeModCommand,
  MOD_COMMANDS,
  runModCommand,
  type ModCommandDeps
} from './mod-commands'

function deps(over: Partial<ModCommandDeps> = {}): ModCommandDeps {
  return {
    cwd: () => '/p',
    type: vi.fn(),
    submit: vi.fn(),
    setColor: vi.fn(),
    tickets: vi.fn(async () => [
      { key: 'MTX-12', summary: 'Fix the login', status: 'Active' },
      { key: 'MTX-345', summary: 'Crash on start', status: 'To Do' }
    ]),
    pickup: vi.fn(async () => ({
      ok: true as const,
      branch: 'bugfix/MTX-12-fix-the-login',
      created: true,
      prompt: 'Look at MTX-12',
      warnings: []
    })),
    createFile: vi.fn(async () => ({ ok: true as const, path: '/p/docs/a.md' })),
    openInEditor: vi.fn(),
    switchBranch: vi.fn(async () => ({ ok: true, branch: 'feature/x' })),
    removeDir: vi.fn(() => ({ ok: true as const, dir: '/lib' })),
    npmScripts: vi.fn(async () => [{ dir: '', name: 'test', command: 'vitest' }]),
    branches: vi.fn(async () => [{ key: 'main' }, { key: 'lib:dev', root: '/lib', repo: 'lib' }]),
    dirs: vi.fn(async () => ['src/', 'docs/']),
    extraDirs: () => [{ name: 'mmxlib', path: '/dev/mmxlib' }],
    askClaudia: vi.fn(() => 1),
    quietClaudia: vi.fn(() => 1),
    summonClaudia: vi.fn(async (away: boolean) => (away ? 'gone' : 'coming')),
    update: vi.fn(async () => 'Up to date: v1.69.0.'),
    awakeUntil: () => null,
    setAwakeUntil: vi.fn(),
    editFile: vi.fn(async (_t: string, arg: string) => ({ ok: true, text: `Opened ${arg}` })),
    files: vi.fn(async () => ['src/a.ts', 'README.md']),
    worktree: vi.fn(async (_t: string, target: string) => ({
      ok: true,
      text: `Opened ${target} in a new worktree tab`
    })),
    branchNames: vi.fn(async () => ['feature/x']),
    ...over
  }
}

describe('runModCommand', () => {
  it('/ct-color tints the tab', async () => {
    const d = deps()
    expect(await runModCommand(d, 't', 'ct-color', ' Orange ')).toEqual({
      text: 'Tab color: orange'
    })
    expect(d.setColor).toHaveBeenCalledWith('t', 'orange')
  })

  it('/ct-add-file creates and opens the file, or says why not', async () => {
    const d = deps()
    expect((await runModCommand(d, 't', 'ct-add-file', 'docs/a.md')).text).toBe('Created docs/a.md')
    expect(d.openInEditor).toHaveBeenCalledWith('t', '/p/docs/a.md')
    const failing = deps({ createFile: async () => ({ ok: false, error: 'exists' }) })
    expect((await runModCommand(failing, 't', 'ct-add-file', 'a.md')).text).toBe('exists')
    expect(
      (await runModCommand(deps({ createFile: async () => null }), 't', 'ct-add-file', 'a')).text
    ).toBe('Not created.')
  })

  it('/ct-edit opens the file and prints what happened', async () => {
    const d = deps()
    expect((await runModCommand(d, 't', 'ct-edit', ' src/a.ts ')).text).toBe('Opened src/a.ts')
    expect(d.editFile).toHaveBeenCalledWith('t', 'src/a.ts')
    expect((await completeModCommand(d, 't', 'ct-edit', 'a')).map((s) => s.text)).toEqual([
      'src/a.ts',
      'README.md'
    ])
  })

  it('/ct-switch tells the model its files may have changed', async () => {
    const r = await runModCommand(deps(), 't', 'ct-switch', 'feature/x')
    expect(r.text).toBe('Switched to feature/x')
    expect(r.context).toContain('re-read before editing')
  })

  it('/ct-npm types the run line, params kept, to finish and send', async () => {
    const d = deps()
    await runModCommand(d, 't', 'ct-npm', 'test --watch')
    expect(d.type).toHaveBeenCalledWith('t', '!npm run test --watch ')
  })

  it('/ct-pickup starts the ticket and hands the session its prompt', async () => {
    const d = deps()
    const r = await runModCommand(d, 't', 'ct-pickup', 'mtx-12')
    expect(d.pickup).toHaveBeenCalledWith('t', 'MTX-12')
    expect(d.submit).toHaveBeenCalledWith('t', 'Look at MTX-12')
    expect(r.text).toBe('Created bugfix/MTX-12-fix-the-login')
    expect((await runModCommand(d, 't', 'ct-pickup', 'login')).text).toMatch(/^Usage/)
  })

  it('/ct-quiet and /ct-quiet-no-more hush Claudia, or say she is not there', async () => {
    const d = deps()
    expect((await runModCommand(d, 't', 'ct-quiet', '')).text).toMatch(/keeps quiet/)
    expect(d.quietClaudia).toHaveBeenCalledWith(true)
    await runModCommand(d, 't', 'ct-quiet-no-more', '')
    expect(d.quietClaudia).toHaveBeenLastCalledWith(false)
    const none = deps({ quietClaudia: () => 0 })
    expect((await runModCommand(none, 't', 'ct-quiet', '')).text).toBe("Claudia isn't connected.")
  })

  it('/claudia-* asks Claudia, or says she is not there', async () => {
    const d = deps()
    expect(await runModCommand(d, 't', 'ct-claudia-waiting', '')).toEqual({
      text: 'Asked Claudia.'
    })
    expect(d.askClaudia).toHaveBeenCalledWith('t', 'waiting')
    const none = deps({ askClaudia: () => 0 })
    expect((await runModCommand(none, 't', 'ct-claudia-status', '')).text).toBe(
      "Claudia isn't connected."
    )
  })

  it('/ct-worktree opens a worktree tab on a branch or ticket, with an optional prompt', async () => {
    const d = deps()
    expect((await runModCommand(d, 't', 'ct-worktree', 'MTX-12  look at the login')).text).toBe(
      'Opened MTX-12 in a new worktree tab'
    )
    expect(d.worktree).toHaveBeenCalledWith('t', 'MTX-12', 'look at the login')
    await runModCommand(d, 't', 'ct-worktree', 'feature/y')
    expect(d.worktree).toHaveBeenLastCalledWith('t', 'feature/y', '')
    expect((await runModCommand(d, 't', 'ct-worktree', ' ')).text).toMatch(/^Usage/)
    expect((await completeModCommand(d, 't', 'ct-worktree', 'login')).map((s) => s.text)).toEqual([
      'MTX-12',
      'feature/x'
    ])
  })

  it('/ct-awake sets, tells and ends the time the Mac stays awake', async () => {
    vi.useFakeTimers()
    onTestFinished(() => void vi.useRealTimers())
    vi.setSystemTime(new Date(2026, 11, 2, 10, 30))
    const d = deps()
    expect(await runModCommand(d, 't', 'ct-awake', '19:00')).toEqual({
      text: 'Keeping the Mac awake until 19:00.'
    })
    expect(d.setAwakeUntil).toHaveBeenCalledWith(new Date(2026, 11, 2, 19, 0).getTime())
    expect(await runModCommand(d, 't', 'ct-awake', 'off')).toEqual({
      text: 'The Mac may sleep again.'
    })
    expect(d.setAwakeUntil).toHaveBeenLastCalledWith(null)
    expect((await runModCommand(d, 't', 'ct-awake', 'soon')).text).toMatch(/^Usage/)
    expect((await runModCommand(d, 't', 'ct-awake', '')).text).toMatch(/^Not keeping/)
    const later = new Date(2026, 11, 3, 1, 30).getTime()
    expect(await runModCommand(deps({ awakeUntil: () => later }), 't', 'ct-awake', '')).toEqual({
      text: 'Keeping the Mac awake until tomorrow 01:30.'
    })
    expect((await completeModCommand(d, 't', 'ct-awake', '1')).map((s) => s.text)).toEqual([
      '11:00',
      '12:00',
      '13:00',
      '1h'
    ])
    vi.setSystemTime(new Date(2026, 11, 2, 10, 50))
    expect((await completeModCommand(d, 't', 'ct-awake', '1')).map((s) => s.text)).toEqual([
      '12:00',
      '13:00',
      '14:00',
      '1h'
    ])
  })

  it('/ct-update installs the newest claude-term, and says what happened', async () => {
    const d = deps()
    expect(await runModCommand(d, 't', 'ct-update', '')).toEqual({ text: 'Up to date: v1.69.0.' })
    expect(d.update).toHaveBeenCalled()
  })

  it("names every command /ct-…, so Claude Code's own can't hide one", () => {
    for (const c of MOD_COMMANDS) expect(c.name).toMatch(/^ct-/)
  })

  it('/ct-summon-claudia starts her, or sends her away', async () => {
    const d = deps()
    expect((await runModCommand(d, 't', 'ct-summon-claudia', '')).text).toBe('coming')
    expect((await runModCommand(d, 't', 'ct-summon-claudia', 'away')).text).toBe('gone')
    expect(d.summonClaudia).toHaveBeenCalledWith(true)
    expect((await runModCommand(d, 't', 'ct-summon-claudia', 'now')).text).toMatch(/^Usage/)
  })

  it('asks for the argument when it is missing', async () => {
    expect((await runModCommand(deps(), 't', 'ct-switch', '  ')).text).toMatch(/^Usage/)
  })
})

describe('completeModCommand', () => {
  it('completes branches, scripts, folders and colors', async () => {
    const d = deps()
    expect((await completeModCommand(d, 't', 'ct-switch', 'ma')).map((s) => s.text)).toEqual([
      'main',
      'lib:dev'
    ])
    expect((await completeModCommand(d, 't', 'ct-npm', 't'))[0]).toMatchObject({
      text: 'test',
      description: 'vitest'
    })
    expect((await completeModCommand(d, 't', 'ct-add-file', 'mm')).map((s) => s.text)).toEqual([
      'src/',
      'docs/',
      '/dev/mmxlib/'
    ])
    expect(await completeModCommand(d, 't', 'ct-pickup', 'mtx-3')).toEqual([
      { text: 'MTX-345', description: 'Crash on start · To Do' }
    ])
    expect((await completeModCommand(d, 't', 'ct-pickup', 'login')).map((s) => s.text)).toEqual([
      'MTX-12'
    ])
    expect((await completeModCommand(d, 't', 'ct-color', 'o')).map((s) => s.text)).toEqual([
      'orange',
      'off'
    ])
  })
})
