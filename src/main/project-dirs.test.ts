import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { settingsAddedDirs } from './project-dirs'

let cwd: string

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'ct-proj-'))
  mkdirSync(join(cwd, '.claude'))
})
afterEach(() => rmSync(cwd, { recursive: true, force: true }))

const write = (file: string, content: unknown): void =>
  writeFileSync(join(cwd, '.claude', file), JSON.stringify(content))

describe('settingsAddedDirs', () => {
  it('reads additionalDirectories from both settings files, deduped', () => {
    write('settings.json', { permissions: { additionalDirectories: ['/a', '/b'] } })
    write('settings.local.json', { permissions: { additionalDirectories: ['/b', '/c'] } })
    expect(settingsAddedDirs(cwd)).toEqual(['/a', '/b', '/c'])
  })

  it('expands ~ and resolves relative paths against the project', () => {
    write('settings.local.json', {
      permissions: { additionalDirectories: ['~/Dev/mmxlib', '../sibling'] }
    })
    expect(settingsAddedDirs(cwd)).toEqual([
      join(homedir(), 'Dev/mmxlib'),
      join(cwd, '..', 'sibling')
    ])
  })

  it('tolerates missing files, invalid JSON, and wrong shapes', () => {
    expect(settingsAddedDirs(cwd)).toEqual([])
    writeFileSync(join(cwd, '.claude', 'settings.json'), '// comment\n{}')
    write('settings.local.json', { permissions: { additionalDirectories: 'nope' } })
    expect(settingsAddedDirs(cwd)).toEqual([])
  })

  it("gives a worktree the main checkout's local settings, not its shared ones", () => {
    const wt = join(cwd, 'wt')
    mkdirSync(join(cwd, '.git/worktrees/wt'), { recursive: true })
    mkdirSync(join(wt, 'sub'), { recursive: true })
    writeFileSync(join(cwd, '.git/worktrees/wt/commondir'), '../..\n')
    writeFileSync(join(wt, '.git'), `gitdir: ${join(cwd, '.git/worktrees/wt')}\n`)
    write('settings.json', { permissions: { additionalDirectories: ['/shared'] } })
    write('settings.local.json', { permissions: { additionalDirectories: ['/local'] } })
    expect(settingsAddedDirs(wt)).toEqual(['/local'])
    expect(settingsAddedDirs(join(wt, 'sub'))).toEqual(['/local'])
    expect(settingsAddedDirs(cwd)).toEqual(['/shared', '/local'])
  })

  it("adds the main checkout's own extraFolders, also for a worktree", () => {
    const wt = join(cwd, 'wt')
    mkdirSync(join(cwd, '.git/worktrees/wt'), { recursive: true })
    mkdirSync(wt)
    writeFileSync(join(cwd, '.git/worktrees/wt/commondir'), '../..\n')
    writeFileSync(join(wt, '.git'), `gitdir: ${join(cwd, '.git/worktrees/wt')}\n`)
    write('settings.local.json', { permissions: { additionalDirectories: ['/lib'] } })
    write('claude-term-settings.local.json', { extraFolders: ['/lib', '~/x', 'docs', 7] })
    const all = ['/lib', join(homedir(), 'x'), join(cwd, 'docs')]
    expect(settingsAddedDirs(cwd)).toEqual(all)
    expect(settingsAddedDirs(wt)).toEqual(all)
  })
})
