import { describe, expect, it, vi } from 'vitest'

vi.mock('./term-registry', () => ({ focusTerm: vi.fn(), visibleScreen: vi.fn() }))

import { menuRowFor, pickInModelMenu, readModelMenu } from './session-model'

const LABELS = [
  '1.  Default (recommended)  Opus 5.6 · For complex work and everyday tasks',
  '2.  Opus 5.6               For complex work and everyday tasks',
  '3.  Fable 5.2              For your toughest challenges',
  '4.  Sonnet 5.6             Most efficient for simpler tasks',
  '5.  Haiku 5.5 ✔            Fastest for quick answers',
  '▸   More models'
]

const menuScreen = (cursor: number, labels = LABELS): string[] => [
  '❯ 1. something said earlier',
  '▔▔▔▔▔▔▔▔',
  '  Select model',
  '  Your pick is the default for new sessions. For other models, use --model.',
  '',
  ...labels.map((l, i) => `  ${i === cursor ? '❯' : ' '} ${l}`),
  '',
  '  ◐ Medium effort (default) ←/→ to adjust',
  '',
  '  ↑/↓ to navigate · s to use this session only · enter to save · esc to cancel'
]
const PROMPT = ['────', '❯ ', '────', '  ⏵⏵ auto mode on (shift+tab to cycle)']

/** A session whose `/model` menu opens after a few looks and follows the arrows. */
function session(
  cursor: number,
  { opens = true, moves = true, labels = LABELS } = {}
): { keys: string[]; run: (alias: string) => Promise<boolean> } {
  const keys: string[] = []
  let looks = -1
  return {
    keys,
    run: (alias) =>
      pickInModelMenu(alias, {
        open: () => (looks = 0),
        screen: () => (opens && looks >= 0 && looks++ > 3 ? menuScreen(cursor, labels) : PROMPT),
        press: (k) => {
          keys.push(k)
          if (moves && k === '\x1b[A') cursor--
          if (moves && k === '\x1b[B') cursor++
        },
        sleep: async () => {}
      })
  }
}

describe('readModelMenu', () => {
  it('reads the rows and the cursor', () => {
    const menu = readModelMenu(menuScreen(4))!
    expect(menu.labels).toHaveLength(6)
    expect(menu.cursor).toBe(4)
  })

  it('reads a footer wrapped by a narrow terminal', () => {
    const rows = menuScreen(0)
    rows.splice(-1, 1, '  ↑/↓ to navigate · s to use this', '  session only · enter to save')
    expect(readModelMenu(rows)?.cursor).toBe(0)
  })

  it('ignores a menu quoted in the conversation', () => {
    expect(readModelMenu([...menuScreen(0), ...PROMPT])).toBeNull()
  })

  it('ignores a menu without the session-only key', () => {
    const rows = menuScreen(0)
    rows[rows.length - 1] = '  ↑/↓ to navigate · enter to save · esc to cancel'
    expect(readModelMenu(rows)).toBeNull()
  })
})

describe('menuRowFor', () => {
  it('tells Opus from the default that happens to be Opus', () => {
    const menu = readModelMenu(menuScreen(0))!
    expect(menuRowFor(menu, 'default')).toBe(0)
    expect(menuRowFor(menu, 'opus')).toBe(1)
    expect(menuRowFor(menu, 'mythos')).toBe(-1)
  })
})

describe('pickInModelMenu', () => {
  it('moves up to the row and takes it for this session', async () => {
    const s = session(4)
    expect(await s.run('fable')).toBe(true)
    expect(s.keys).toEqual(['\x1b[A', '\x1b[A', 's'])
  })

  it('moves down, and presses only s when already there', async () => {
    const down = session(0)
    await down.run('opus')
    expect(down.keys).toEqual(['\x1b[B', 's'])
    const there = session(4)
    await there.run('haiku')
    expect(there.keys).toEqual(['s'])
  })

  it('presses nothing when the menu never opens or lacks the model', async () => {
    const closed = session(0, { opens: false })
    expect(await closed.run('opus')).toBe(false)
    const lacking = session(0, { labels: LABELS.slice(0, 2) })
    expect(await lacking.run('haiku')).toBe(false)
    expect([...closed.keys, ...lacking.keys]).toEqual([])
  })

  it('gives up without picking when the cursor does not move', async () => {
    const s = session(4, { moves: false })
    expect(await s.run('opus')).toBe(false)
    expect(s.keys).toEqual(['\x1b[A'])
  })
})
