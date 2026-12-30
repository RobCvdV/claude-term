import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const spawn = vi.hoisted(() => vi.fn())
vi.mock('node-pty', () => ({ spawn }))
vi.mock('./shell-env', () => ({
  loginShellEnv: async () => ({}),
  resolveShell: async () => '/bin/zsh',
  resolveClaudePath: async () => 'claude'
}))
vi.mock('./settings-overlay', () => ({
  buildSettingsOverlay: () => '{}',
  setupClaudeLauncher: async () => ({})
}))

import { PtyManager } from './pty-manager'

const make = (): PtyManager =>
  new PtyManager(() => ({ port: 1, token: 't' }), { data: () => {}, exit: () => {} })

beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  spawn.mockReset()
})

describe('injectPrompt', () => {
  it('types into a tab with a terminal', async () => {
    const write = vi.fn()
    spawn.mockReturnValue({ write, onData: () => {}, onExit: () => {} })
    const ptys = make()
    await ptys.create('t1', '/dev')
    expect(ptys.injectPrompt('t1', 'hello')).toBe(true)
    expect(write).toHaveBeenCalledWith('\x1b[200~hello\x1b[201~')
  })

  // v1.88.1 could not start any terminal, and prompts for its tabs vanished
  it('says no for a restored tab whose terminal never started', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    spawn.mockImplementation(() => {
      throw new Error('posix_spawnp failed.')
    })
    const ptys = make()
    ptys.queueRevive('t1', () => ptys.create('t1', '/dev', 's1'))
    await vi.advanceTimersByTimeAsync(20_000)
    expect(log).toHaveBeenCalled()
    expect(ptys.injectPrompt('t1', 'hello')).toBe(false)
    log.mockRestore()
  })
})
