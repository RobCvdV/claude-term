import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PROJECT_COLORS } from '../shared/project-colors'
import { SETTINGS_FILE } from './project-settings'
import { repoOf, TabLooks } from './tab-looks'

const TMS = PROJECT_COLORS['mendrix-tms']

let dir: string
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'ct-looks-')))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function setup(): {
  looks: TabLooks
  cwds: Map<string, string>
  repos: Record<string, string>
  overrides: () => Record<string, string>
} {
  const cwds = new Map<string, string>()
  const repos: Record<string, string> = { '/tms': 'mendrix-tms', '/tms-3': 'mendrix-tms' }
  let map: Record<string, string> = {}
  const looks = new TabLooks({
    cwdOf: (id) => cwds.get(id) ?? null,
    repoOf: async (cwd) => repos[cwd] ?? null,
    overrides: () => map,
    setOverrides: (m) => (map = m)
  })
  return { looks, cwds, repos, overrides: () => map }
}

const saveFolderColor = (tabColor: string): void => {
  mkdirSync(join(dir, '.claude'))
  writeFileSync(join(dir, SETTINGS_FILE), JSON.stringify({ tabColor }))
}

describe('TabLooks', () => {
  it('gives every checkout of a project its colour and no number', async () => {
    const { looks, cwds } = setup()
    cwds.set('a', '/tms').set('b', '/tms-3')
    expect(await looks.look('a')).toEqual({ color: TMS, work: null })
    expect(await looks.look('b')).toEqual({ color: TMS, work: null })
  })

  it("lets the project win from a checkout's own saved colour", async () => {
    const { looks, cwds, repos } = setup()
    saveFolderColor('red')
    repos[dir] = 'mendrix-tms'
    cwds.set('a', dir)
    expect((await looks.look('a')).color).toBe(TMS)
  })

  it('numbers other work, each with a colour it keeps', async () => {
    const { looks, cwds } = setup()
    cwds.set('a', homedir()).set('b', dir)
    const a = await looks.look('a')
    const b = await looks.look('b')
    expect([a.work, b.work]).toEqual([1, 2])
    expect(a.color).not.toBe(b.color)
    expect(await looks.look('a')).toEqual(a)
    looks.forget('a')
    cwds.set('c', dir)
    expect((await looks.look('c')).work).toBe(1)
  })

  it('keeps a colour chosen for a folder that is no project', async () => {
    const { looks, cwds } = setup()
    saveFolderColor('#006633')
    cwds.set('a', dir)
    expect(await looks.look('a')).toEqual({ color: '#006633', work: 1 })
  })

  it('drops the number when the tab turns out to be in a project', async () => {
    const { looks, cwds } = setup()
    cwds.set('a', homedir())
    expect((await looks.look('a')).work).toBe(1)
    cwds.set('a', '/tms')
    expect(await looks.look('a')).toEqual({ color: TMS, work: null })
    cwds.set('b', homedir())
    expect((await looks.look('b')).work).toBe(1)
  })

  it('takes no number for a tab that closes or moves during the lookup', async () => {
    const { looks, cwds } = setup()
    cwds.set('gone', dir).set('moved', dir)
    const looking = [looks.look('gone'), looks.look('moved')]
    cwds.delete('gone')
    cwds.set('moved', '/tms')
    expect(await Promise.all(looking)).toEqual([
      { color: null, work: null },
      { color: TMS, work: null }
    ])
    cwds.set('next', dir)
    expect((await looks.look('next')).work).toBe(1)
  })

  it('restores a saved number and colour, unless the number is taken', async () => {
    const { looks, cwds } = setup()
    cwds.set('a', dir).set('b', dir).set('c', dir)
    looks.restore('a', { n: 3, color: '#abcdef' })
    looks.restore('b', { n: 3 })
    expect(await looks.look('a')).toEqual({ color: '#abcdef', work: 3 })
    expect(await looks.look('b')).toEqual({ color: null, work: 1 })
    expect((await looks.look('c')).work).toBe(2)
  })

  it('sets a colour for the whole project, switches it off and resets it', async () => {
    const { looks, cwds, overrides } = setup()
    cwds.set('a', '/tms').set('b', '/tms-3')
    expect((await looks.setColor('a', 'teal')).color).toBe('teal')
    expect((await looks.look('b')).color).toBe('teal')
    expect((await looks.setColor('b', 'off')).color).toBeNull()
    expect((await looks.setColor('a', 'reset')).color).toBe(TMS)
    expect(overrides()).toEqual({})
  })

  it('sets a colour for other work with its folder, but never for the home folder', async () => {
    const { looks, cwds, overrides } = setup()
    cwds.set('a', dir).set('home', homedir())
    const homeFile = existsSync(join(homedir(), SETTINGS_FILE))
    expect(await looks.setColor('a', 'teal')).toEqual({ color: 'teal', work: 1 })
    expect(await looks.setColor('home', 'pink')).toEqual({ color: 'pink', work: 2 })
    expect(existsSync(join(homedir(), SETTINGS_FILE))).toBe(homeFile)
    cwds.set('b', dir)
    expect((await looks.look('b')).color).toBe('teal')
    expect((await looks.setColor('a', 'off')).color).toBeNull()
    expect((await looks.setColor('a', 'reset')).color).toMatch(/^#/)
    expect(overrides()).toEqual({})
  })
})

describe('repoOf', () => {
  const git = (cwd: string, ...args: string[]): void =>
    void execFileSync(
      'git',
      ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
      { cwd, stdio: 'ignore' }
    )
  const repo = (name: string, origin?: string): string => {
    const root = join(dir, name)
    mkdirSync(join(root, 'src'), { recursive: true })
    git(root, 'init')
    if (origin) git(root, 'remote', 'add', 'origin', origin)
    git(root, 'commit', '--allow-empty', '-m', 'x')
    return root
  }

  it("goes by origin's name in clones, worktrees and subfolders", async () => {
    const root = repo('tms-MTX-1', 'git@ssh.bitbucket.org:mendrix/mendrix-tms.git')
    const wt = join(dir, '.worktrees/some-topic')
    git(root, 'worktree', 'add', wt)
    expect(await repoOf(root)).toBe('mendrix-tms')
    expect(await repoOf(join(root, 'src'))).toBe('mendrix-tms')
    expect(await repoOf(wt)).toBe('mendrix-tms')
  }, 20_000)

  it("goes by the main checkout's folder without an origin", async () => {
    const root = repo('eyo-cordova-background-geolocation-2')
    const wt = join(dir, 'other')
    git(root, 'worktree', 'add', wt)
    expect(await repoOf(wt)).toBe('eyo-cordova-background-geolocation')
  }, 20_000)

  it('is null outside git', async () => {
    expect(await repoOf(dir)).toBeNull()
  })
})
