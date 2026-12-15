import { describe, expect, it } from 'vitest'
import { findGitBash, windowsShell } from './shell-env'

const has =
  (...paths: string[]) =>
  (p: string): boolean =>
    paths.includes(p)

describe('findGitBash', () => {
  it('finds Git for Windows under Program Files', () => {
    const env = { ProgramFiles: 'C:\\Program Files' }
    expect(findGitBash(env, has('C:\\Program Files\\Git\\bin\\bash.exe'))).toBe(
      'C:\\Program Files\\Git\\bin\\bash.exe'
    )
  })

  it('prefers the path Claude Code itself is told to use', () => {
    const env = { CLAUDE_CODE_GIT_BASH_PATH: 'D:\\Git\\bin\\bash.exe', ProgramFiles: 'C:\\PF' }
    const exists = has('D:\\Git\\bin\\bash.exe', 'C:\\PF\\Git\\bin\\bash.exe')
    expect(findGitBash(env, exists)).toBe('D:\\Git\\bin\\bash.exe')
  })

  it('finds it next to git.exe on PATH', () => {
    const env = { PATH: 'C:\\Windows\\System32;E:\\Tools\\Git\\cmd' }
    const exists = has('E:\\Tools\\Git\\cmd\\git.exe', 'E:\\Tools\\Git\\bin\\bash.exe')
    expect(findGitBash(env, exists)).toBe('E:\\Tools\\Git\\bin\\bash.exe')
  })

  it("never picks System32's bash.exe, which is WSL", () => {
    const env = { PATH: 'C:\\Windows\\System32' }
    const exists = has('C:\\Windows\\System32\\git.exe', 'C:\\Windows\\System32\\bash.exe')
    expect(findGitBash(env, exists)).toBeNull()
  })
})

describe('windowsShell', () => {
  it('falls back to PowerShell without Git', () => {
    const ps = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
    expect(windowsShell({ SystemRoot: 'C:\\Windows' }, has(ps))).toBe(ps)
  })

  it('falls back to cmd without PowerShell', () => {
    expect(windowsShell({ ComSpec: 'C:\\Windows\\system32\\cmd.exe' }, () => false)).toBe(
      'C:\\Windows\\system32\\cmd.exe'
    )
  })
})
