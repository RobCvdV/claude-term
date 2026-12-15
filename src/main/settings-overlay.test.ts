import { spawnSync } from 'child_process'
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, expect, it, vi } from 'vitest'

const userData = mkdtempSync(join(tmpdir(), 'ct-overlay-'))
const fakeClaude = join(userData, 'fake-claude')
const argsLog = join(userData, 'args.log')

vi.mock('electron', () => ({ app: { getPath: () => userData } }))
vi.mock('./shell-env', async (orig) => ({
  ...(await orig<typeof import('./shell-env')>()),
  resolveClaudePath: async () => fakeClaude
}))

const { setupClaudeLauncher, shellKind } = await import('./settings-overlay')

describe('shellKind', () => {
  it.each([
    ['/bin/zsh', 'zsh'],
    ['/usr/local/bin/bash', 'bash'],
    ['C:\\Program Files\\Git\\bin\\bash.exe', 'bash'],
    ['C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', 'powershell'],
    ['C:\\Program Files\\PowerShell\\7\\pwsh.exe', 'powershell'],
    ['C:\\Windows\\system32\\cmd.exe', 'cmd'],
    ['/usr/bin/fish', 'other']
  ])('%s is %s', (shell, kind) => expect(shellKind(shell)).toBe(kind))
})

describe('setupClaudeLauncher', () => {
  it('starts PowerShell plainly, with claude unwrapped', async () => {
    expect(await setupClaudeLauncher('C:\\x\\powershell.exe')).toEqual({
      env: {},
      args: ['-NoLogo'],
      hooked: false
    })
  })

  it("bash: the rcfile wraps claude and starts the tab's first prompt", async () => {
    writeFileSync(fakeClaude, `#!/bin/bash\nprintf '%s\\n' "$@" > '${argsLog}'\n`)
    chmodSync(fakeClaude, 0o755)
    const launch = await setupClaudeLauncher('/bin/bash')
    expect(launch.hooked).toBe(true)
    const res = spawnSync('bash', launch.args, {
      input: 'exit\n',
      cwd: userData, // not a git repo: the session namer prints no --name
      env: {
        PATH: process.env.PATH,
        HOME: userData,
        CLAUDE_TERM_SETTINGS: '{"x":1}',
        CLAUDE_TERM_PROMPT: 'hello there'
      },
      encoding: 'utf8',
      timeout: 10_000
    })
    expect(res.status).toBe(0)
    const args = readFileSync(argsLog, 'utf8').trim().split('\n')
    expect(args[0]).toBe('--settings')
    expect(args[1]).toBe('{"x":1}')
    expect(args[2]).toBe('--plugin-dir')
    expect(args.at(-1)).toBe('hello there')
  })
})
