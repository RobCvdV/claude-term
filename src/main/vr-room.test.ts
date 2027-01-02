import { describe, expect, it } from 'vitest'
import { freePlace, halfWidth, placeCommand, VrRoom, type Ask } from './vr-room'

interface Panel {
  id: string
  pid: number
  title: string
  panel: number | null
  floating: boolean
  x: number
  z: number
  width: number
}

/** A stand-in for Frametop, with your head at the origin looking along -z. */
function frametop(windows: Partial<Panel>[]): { all: Panel[]; asked: string[]; room: VrRoom } {
  let next = 4
  const all = windows.map((w, i) => ({
    id: `w${i}`,
    pid: 7,
    title: '',
    panel: null,
    floating: false,
    x: 0,
    z: -1,
    width: 1,
    ...w
  })) as Panel[]
  const asked: string[] = []
  const ask: Ask = async (_socket, text) => {
    asked.push(text)
    const [cmd, arg, ...rest] = text.split(' ')
    if (cmd === 'spotlist') return `ok ${JSON.stringify(all)}`
    if (cmd === 'head') return 'ok 0 1.6 0 0'
    if (cmd === 'float') {
      const w = all.find((p) => p.id === arg)!
      Object.assign(w, { floating: true, panel: next++ })
      return 'ok'
    }
    const w = all.find((p) => p.panel === Number(arg))!
    if (cmd === 'get') return `ok ${w.x} 1.5 ${w.z} 1 0 0 0 1 0 0 0 1 ${w.width} 0.6 0 none`
    if (cmd === 'place') {
      Object.assign(w, { x: Number(rest[0]), z: Number(rest[2]) })
      return 'ok'
    }
    return 'error unknown command'
  }
  return { all, asked, room: new VrRoom({ ask, pid: 7, sleep: async () => {} }) }
}

describe('freePlace', () => {
  it('starts straight ahead, then right, then left', () => {
    const half = halfWidth(1)
    const taken = [{ at: 0, half }]
    expect(freePlace([], half)).toBe(0)
    const right = freePlace(taken, half)!
    expect(right).toBeLessThan(0)
    expect(freePlace([...taken, { at: right, half }], half)).toBe(-right)
  })

  it('gives up when you are surrounded', () => {
    expect(freePlace([{ at: 0, half: 180 }], 10)).toBeNull()
  })
})

describe('placeCommand', () => {
  it('hangs a panel on your left at positive angles, facing you', () => {
    const [, n, x, , z, yaw] = placeCommand(5, { x: 0, y: 1.6, z: 0, yaw: 0 }, 90).split(' ')
    expect([n, Number(x), Math.abs(Number(z)), Number(yaw)]).toEqual(['5', -1.5, 0, 90])
  })
})

describe('VrRoom', () => {
  it('puts Claudia in the middle and a project on each side, and leaves other apps alone', async () => {
    const { all, room } = frametop([
      { title: 'claude-term — one' },
      { title: 'claude-term — two' },
      { title: 'Claudia', pid: 9 },
      { title: 'Firefox', pid: 11 }
    ])
    expect(await room.settle()).toBe('3 windows around you.')
    const [one, two, claudia, firefox] = all
    expect(claudia.x).toBeCloseTo(0)
    expect(one.x).toBeGreaterThan(0.9)
    expect(two.x).toBeCloseTo(-one.x)
    expect(firefox.floating).toBe(false)
  })

  it('leaves windows you moved or docked where they are, until you ask to arrange', async () => {
    const { all, asked, room } = frametop([{ title: 'claude-term — one' }, { title: 'Claudia' }])
    await room.settle()
    all[0].floating = false
    all[0].panel = null
    all.push({ ...all[0], id: 'new', title: 'claude-term — two' })
    asked.length = 0
    await room.settle()
    expect(asked.filter((a) => a.startsWith('float'))).toEqual(['float new'])
    await room.arrange()
    expect(all[0].floating).toBe(true)
  })

  it('keeps the middle free for Claudia when she comes later', async () => {
    const { all, room } = frametop([{ title: 'claude-term — one' }])
    await room.settle()
    all.push({ ...all[0], id: 'her', title: 'Claudia', pid: 9, floating: false, panel: null })
    await room.settle()
    expect(Math.abs(all[0].x)).toBeGreaterThan(0.5)
    expect(all[1].x).toBeCloseTo(0)
  })

  it('says why when Frametop does not answer', async () => {
    const room = new VrRoom({
      ask: async () => Promise.reject(new Error('no answer')),
      pid: 7,
      sleep: async () => {}
    })
    expect(await room.settle()).toBe('no answer')
  })
})
