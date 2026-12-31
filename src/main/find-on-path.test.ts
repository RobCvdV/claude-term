import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { delimiter, join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { findOnPath } from './find-on-path'
import { git } from './jira-start'

let root = ''
const folder = (name: string): string => {
  const dir = join(root, name)
  mkdirSync(dir, { recursive: true })
  return dir
}
const program = (dir: string, name: string, says = ''): string => {
  const file = join(folder(dir), name)
  writeFileSync(file, `#!/bin/sh\necho ${says}\n`)
  chmodSync(file, 0o755)
  return file
}
const pathOf = (...dirs: string[]): string => dirs.map((d) => join(root, d)).join(delimiter)

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ct-path-'))
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

describe('findOnPath', () => {
  it('takes the first folder that has it, past folders without it or that are gone', () => {
    folder('empty')
    const first = program('first', 'git')
    program('second', 'git')
    expect(findOnPath('git', pathOf('gone', 'empty', 'first', 'second'))).toBe(first)
  })

  it('passes over a folder and a file that cannot run with the same name', () => {
    folder('a/git')
    writeFileSync(join(folder('b'), 'git'), '')
    const real = program('c', 'git')
    expect(findOnPath('git', pathOf('a', 'b', 'c'))).toBe(real)
  })

  it('gives the name itself when nothing has it, or the PATH is empty', () => {
    expect(findOnPath('git', pathOf('gone'))).toBe('git')
    expect(findOnPath('git', '')).toBe('git')
  })

  it('leaves out folders that are not full paths', () => {
    const real = program('a', 'git')
    expect(findOnPath('git', ['~/bin', '.', '', join(root, 'a')].join(delimiter))).toBe(real)
    expect(findOnPath('eslint', join('node_modules', '.bin'))).toBe('eslint')
  })

  it('goes by the PATH of the app, and sees at once what is installed or removed', () => {
    vi.stubEnv('PATH', pathOf('new', 'old'))
    const old = program('old', 'git')
    expect(findOnPath('git')).toBe(old)
    const newer = program('new', 'git')
    expect(findOnPath('git')).toBe(newer)
    rmSync(newer)
    expect(findOnPath('git')).toBe(old)
  })
})

describe('starting git', () => {
  it('runs the one that comes first on the PATH', async () => {
    program('mine', 'git', 'mine')
    program('other', 'git', 'other')
    vi.stubEnv('PATH', [pathOf('gone', 'mine', 'other'), process.env.PATH].join(delimiter))
    expect(await git(root, ['status'])).toBe('mine')
  })

  it('still says so when there is no git at all', async () => {
    vi.stubEnv('PATH', pathOf('gone'))
    await expect(git(root, ['status'])).rejects.toThrow('ENOENT')
  })
})
