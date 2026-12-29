/** The tab colour of each project, and the look of a tab that belongs to none. */

/** Repo name on origin → colour. `projectColors` in app-settings.json adds to it and wins. */
export const PROJECT_COLORS: Readonly<Record<string, string>> = {
  'mendrix-tms': '#8833cc',
  'mendrix-mobile-cordova': '#ff0000',
  'mendrix-mobile-next': '#6699ff',
  'mendrix-mobile-crossdock': '#22bb55',
  mmxlib: '#ffee44',
  qedit: '#22dddd',
  'eyo-cordova-background-geolocation': '#ff33cc',
  'claude-term': '#ff8822',
  'claude-term-companion': '#ff8822',
  'claude-term-protocol': '#ff8822',
  'ai-face': '#ffaacc'
}

/** In `projectColors`: a project whose tabs get no colour. */
export const NO_COLOR = 'off'

export interface TabLook {
  color: string | null
  /** N of its temporary name "Work N"; null for a tab of a known project */
  work: number | null
}

/** A known project's colour (null: switched off); undefined when `repo` isn't one. */
export function projectColor(
  repo: string,
  overrides: Readonly<Record<string, string>>
): string | null | undefined {
  const color = [overrides, PROJECT_COLORS].find((m) => Object.hasOwn(m, repo))?.[repo]
  return color === NO_COLOR ? null : color
}

export const workName = (n: number): string => `Work ${n}`

/** The lowest number no open tab has. */
export function freeWorkNumber(taken: Iterable<number>): number {
  const used = new Set(taken)
  let n = 1
  while (used.has(n)) n++
  return n
}

type Lab = [number, number, number]

/** `#rrggbb` in OKLab, where distance matches how different colours look. */
function oklab(hex: string): Lab | null {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return null
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  ]
}

/** How light a `#rrggbb` colour looks, 0 to 1. */
export const lightness = (hex: string): number => oklab(hex)?.[0] ?? 0

/** How different two `#rrggbb` colours look; Infinity when one isn't of that form. */
export function colorDistance(a: string, b: string): number {
  const [x, y] = [oklab(a), oklab(b)]
  return x && y ? Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]) : Infinity
}

function hslToHex(h: number, s: number, l: number): string {
  const channel = (n: number): string => {
    const k = (n + h / 30) % 12
    const c = l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1))
    return Math.round(c * 255)
      .toString(16)
      .padStart(2, '0')
  }
  return `#${channel(0)}${channel(8)}${channel(4)}`
}

const CANDIDATES = 64
/** OKLab lightness below which a line hardly shows on the dark tab bar */
const MIN_LIGHTNESS = 0.58

/** A random colour that shows on the tab bar and is unlike the `taken` ones. */
export function randomWorkColor(
  taken: readonly string[],
  random: () => number = Math.random
): string {
  let best = ''
  let bestGap = -1
  for (let i = 0; i < CANDIDATES; i++) {
    const color = hslToHex(random() * 360, 0.15 + random() * 0.75, 0.4 + random() * 0.48)
    const dark = lightness(color) < MIN_LIGHTNESS
    const gap = dark ? 0 : Math.min(Infinity, ...taken.map((t) => colorDistance(color, t)))
    if (gap > bestGap) [best, bestGap] = [color, gap]
  }
  return best
}
