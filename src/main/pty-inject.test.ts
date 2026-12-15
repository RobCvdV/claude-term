import { describe, expect, it, vi } from 'vitest'

vi.mock('node-pty', () => ({}))
vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }))
const { injectedCommand } = await import('./pty-manager')

describe('injectedCommand', () => {
  it('resumes with the first prompt in PowerShell syntax', () => {
    expect(injectedCommand('powershell', { resume: 'abc', prompt: true, setup: true })).toBe(
      'Invoke-Expression $env:CLAUDE_TERM_SETUP; claude --resume abc "$env:CLAUDE_TERM_PROMPT"'
    )
  })

  it('attaches with the real binary via the call operator in PowerShell', () => {
    const attach = { claude: 'C:\\u\\.local\\bin\\claude.exe', jobId: 'j1' }
    expect(injectedCommand('powershell', { attach, prompt: false, setup: true })).toBe(
      '& "C:\\u\\.local\\bin\\claude.exe" attach j1'
    )
  })

  it('uses %VAR% in cmd and skips the setup there', () => {
    expect(injectedCommand('cmd', { prompt: true, setup: true })).toBe(
      'claude "%CLAUDE_TERM_PROMPT%"'
    )
  })

  it('keeps POSIX syntax for other shells', () => {
    expect(injectedCommand('other', { prompt: true, setup: true })).toBe(
      'eval "$CLAUDE_TERM_SETUP"; claude "$CLAUDE_TERM_PROMPT"'
    )
  })

  it('types nothing for a plain new tab', () => {
    expect(injectedCommand('powershell', { prompt: false, setup: false })).toBe('')
  })
})
