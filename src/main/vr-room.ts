/**
 * The windows as panels around you, on a Steam Frame running Frametop
 * (https://github.com/Frametop/frametop): Claudia in the middle, each project's window beside
 * her. Frametop floats and moves windows when asked on its sockets; without it nothing happens.
 */

/** how far away the panels hang, in metres */
const DISTANCE = 1.5
/** room between two panels, in degrees */
const GAP = 4
/** a little below eye level */
const DROP = 0.1
/** the places looked at, in degrees from straight ahead */
const STEP = 2
const FURTHEST = 150
/** half the room kept straight ahead for Claudia while she isn't there, in degrees */
const HER_PLACE = 20
const POLL_MS = 250
/** a window takes a moment to show up, and another to float */
const APPEAR_MS = 5_000

export type Ask = (socket: 'frametop_float' | 'ft_screens', text: string) => Promise<string>

interface FloatWindow {
  id: string
  pid: number
  title: string
  panel: number | null
  floating: boolean
}

/** Where a panel is, seen from you: its middle and half its width, in degrees; left is positive. */
export interface Span {
  at: number
  half: number
}

export interface Head {
  x: number
  y: number
  z: number
  yaw: number
}

const deg = (rad: number): number => (rad * 180) / Math.PI
const rad = (d: number): number => (d * Math.PI) / 180
/** into -180…180 */
const wrap = (d: number): number => ((((d + 180) % 360) + 360) % 360) - 180

/** Half the angle a panel this many metres wide takes up. */
export const halfWidth = (metres: number): number => deg(Math.atan(metres / 2 / DISTANCE))

/** The free place nearest to straight ahead, right before left; null when you are surrounded. */
export function freePlace(taken: Span[], half: number): number | null {
  const fits = (at: number): boolean =>
    taken.every((t) => Math.abs(wrap(t.at - at)) >= t.half + half + GAP)
  for (let d = 0; d <= FURTHEST; d += STEP) {
    if (fits(-d)) return d && -d
    if (fits(d)) return d
  }
  return null
}

/** ft-screens' `place` for a panel at this angle, facing you. */
export function placeCommand(panel: number, head: Head, at: number): string {
  const yaw = head.yaw + at
  const n = [
    head.x - Math.sin(rad(yaw)) * DISTANCE,
    head.y - DROP,
    head.z - Math.cos(rad(yaw)) * DISTANCE,
    yaw
  ]
  return `place ${panel} ${n.map((v) => v.toFixed(3)).join(' ')} 0 0`
}

const isClaudia = (w: FloatWindow): boolean => /^Claudia( DEV)?$/.test(w.title)

export class VrRoom {
  /** floated or left alone before: one you put back on the desktop stays there */
  private known = new Set<string>()
  private turn: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly opts: {
      ask: Ask
      pid: number
      sleep: (ms: number) => Promise<unknown>
    }
  ) {}

  /** Floats windows that are new, each in a free place; the others stay where you put them. */
  settle(): Promise<string> {
    return this.inTurn(() => this.place(false))
  }

  /** Puts every window around you again, from where you look now. */
  arrange(): Promise<string> {
    return this.inTurn(() => this.place(true))
  }

  private inTurn(job: () => Promise<string>): Promise<string> {
    const run = this.turn.then(job).catch((err: Error) => err.message)
    this.turn = run
    return run
  }

  private async windows(): Promise<FloatWindow[]> {
    const reply = await this.say('frametop_float', 'spotlist')
    const all = JSON.parse(reply) as FloatWindow[]
    return all
      .filter((w) => w.pid === this.opts.pid || isClaudia(w))
      .sort((a, b) => Number(isClaudia(b)) - Number(isClaudia(a)))
  }

  /** The reply without its `ok`; throws on anything else. */
  private async say(socket: Parameters<Ask>[0], text: string): Promise<string> {
    const reply = (await this.opts.ask(socket, text)).trim()
    if (!/^ok\b/.test(reply)) throw new Error(reply || 'Frametop gave no answer')
    return reply.slice(2).trim()
  }

  private async place(all: boolean): Promise<string> {
    const wanted = (list: FloatWindow[]): FloatWindow[] =>
      all ? list : list.filter((w) => !this.known.has(w.id))
    let mine = await this.windows()
    for (let ms = 0; !wanted(mine).length && ms < APPEAR_MS; ms += POLL_MS) {
      await this.opts.sleep(POLL_MS)
      mine = await this.windows()
    }
    const todo = wanted(mine).map((w) => w.id)
    if (!todo.length) return 'No windows to place.'
    for (const w of mine)
      if (todo.includes(w.id) && !w.floating) await this.say('frametop_float', `float ${w.id}`)
    const floats = (id: string): FloatWindow | undefined =>
      mine.find((w) => w.id === id && w.floating && w.panel !== null)
    for (let ms = 0; !todo.every(floats) && ms < APPEAR_MS; ms += POLL_MS) {
      await this.opts.sleep(POLL_MS)
      mine = await this.windows()
    }

    const [x, y, z, yaw] = (await this.say('ft_screens', 'head')).split(/\s+/).map(Number)
    const head = { x, y, z, yaw }
    const taken: Span[] = []
    if (!all)
      for (const w of mine)
        if (w.floating && w.panel !== null && !todo.includes(w.id))
          taken.push(await this.spanOf(w.panel, head))
    if (!mine.some(isClaudia)) taken.push({ at: 0, half: HER_PLACE })
    let placed = 0
    for (const id of todo) {
      const w = floats(id)
      // it never floated, e.g. because every floating window is in use: it stays on the desktop
      this.known.add(id)
      if (!w || w.panel === null) continue
      const { half } = await this.spanOf(w.panel, head)
      const at = freePlace(taken, half)
      if (at === null) continue
      await this.say('ft_screens', placeCommand(w.panel, head, at))
      taken.push({ at, half })
      placed++
    }
    return `${placed} window${placed === 1 ? '' : 's'} around you.`
  }

  /** ft-screens' `get`: the panel's centre first, its width in metres as the 13th number. */
  private async spanOf(panel: number, head: Head): Promise<Span> {
    const n = (await this.say('ft_screens', `get ${panel}`)).split(/\s+/).map(Number)
    return {
      at: wrap(deg(Math.atan2(head.x - n[0], head.z - n[2])) - head.yaw),
      half: halfWidth(n[12])
    }
  }
}
