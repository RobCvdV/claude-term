import { useEffect, useRef, useState } from 'react'
import {
  AWAKE_DAYS,
  AWAKE_WEEK,
  awakeChoices,
  awakeLabel,
  hm,
  parseHm,
  type AwakeSchedule,
  type AwakeWindow
} from 'claude-term-protocol'
import { useAppSettings } from '../use-app-settings'
import { useDismiss } from '../use-dismiss'

/** A day's time when you first tick it. */
const DEFAULT_WINDOW: AwakeWindow = { from: 8 * 60, to: 18 * 60 }

/** A tiny clock face whose hands point at `until`; empty while the Mac may sleep. */
export function ClockFace({ until }: { until: number | null }): React.JSX.Element {
  const at = until ? new Date(until) : null
  const minute = at ? at.getMinutes() * 6 : 0
  const hour = at ? ((at.getHours() % 12) + at.getMinutes() / 60) * 30 : 0
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
    >
      <circle cx="12" cy="12" r="10" strokeDasharray={at ? undefined : '3 3'} />
      {at && (
        <>
          <line x1="12" y1="12" x2="12" y2="6.5" transform={`rotate(${hour} 12 12)`} />
          <line
            x1="12"
            y1="12"
            x2="12"
            y2="4"
            strokeWidth="1.5"
            transform={`rotate(${minute} 12 12)`}
          />
        </>
      )}
    </svg>
  )
}

function DayRow({
  day,
  window: w,
  onChange
}: {
  day: number
  window: AwakeWindow | null
  onChange: (w: AwakeWindow | null) => void
}): React.JSX.Element {
  const time = (key: 'from' | 'to', value: string): void => {
    const minutes = parseHm(value)
    if (minutes === null || !w) return
    onChange({ ...w, [key]: key === 'from' ? Math.min(minutes, 1439) : minutes })
  }
  return (
    <label className={`awake-day ${w ? '' : 'off'}`}>
      <input
        type="checkbox"
        checked={!!w}
        onChange={(e) => onChange(e.target.checked ? DEFAULT_WINDOW : null)}
      />
      <span className="awake-day-name">{AWAKE_DAYS[day]}</span>
      <input
        type="time"
        disabled={!w}
        value={hm((w ?? DEFAULT_WINDOW).from)}
        onChange={(e) => time('from', e.target.value)}
      />
      <span className="awake-dash">–</span>
      <input
        type="time"
        disabled={!w}
        value={hm((w ?? DEFAULT_WINDOW).to % 1440)}
        onChange={(e) => time('to', e.target.value)}
      />
    </label>
  )
}

/**
 * The status bar's keep-awake clock: its hands and label say until when the Mac
 * is kept from sleeping. A click opens a choice of end times, "Let it sleep",
 * and the times each day that keep it awake by themselves.
 */
export function AwakeClock(): React.JSX.Element {
  const settings = useAppSettings()
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState({ right: 0, bottom: 0 })
  const [custom, setCustom] = useState('')
  const anchor = useRef<HTMLSpanElement>(null)
  useDismiss(open, anchor, () => setOpen(false))

  // a hold that runs out has to leave the clock without a settings change
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(id)
  }, [])

  const until =
    settings.awakeUntil !== null && settings.awakeUntil > now ? settings.awakeUntil : null
  const scheduled = until !== null && until === settings.awakeScheduleApplied
  const schedule = settings.awakeSchedule

  const set = (awakeUntil: number | null): void => {
    void window.claudeTerm.setAppSettings({ awakeUntil })
    setOpen(false)
  }
  const setDay = (day: number, w: AwakeWindow | null): void => {
    const awakeSchedule = schedule.map((x, i) => (i === day ? w : x)) as AwakeSchedule
    void window.claudeTerm.setAppSettings({ awakeSchedule })
  }
  const setCustomTime = (): void => {
    const minutes = parseHm(custom)
    if (minutes === null) return
    const at = new Date()
    at.setHours(Math.floor(minutes / 60), minutes % 60, 0, 0)
    if (at.getTime() <= Date.now()) at.setDate(at.getDate() + 1)
    set(at.getTime())
  }
  const show = (): void => {
    const r = anchor.current?.getBoundingClientRect()
    if (r) setPos({ right: window.innerWidth - r.right, bottom: window.innerHeight - r.top })
    setCustom('')
    setNow(Date.now())
    setOpen(true)
  }

  const label = until ? awakeLabel(until, new Date(now)) : null
  return (
    <span ref={anchor} className="pr-menu">
      <button
        className={`awake-clock ${until ? 'on' : ''}`}
        onClick={() => (open ? setOpen(false) : show())}
        title={
          until
            ? `The Mac${settings.awakeScreen ? ' and its screen stay' : ' stays'} awake until ${label}${scheduled ? ' (today’s set time)' : ''} — click to change or let it sleep`
            : 'The Mac may sleep — click to keep it awake'
        }
      >
        <ClockFace until={until} />
        {label && <span>{label}</span>}
      </button>
      {open && (
        <div
          className="pr-dropdown awake-dropdown"
          style={{ right: pos.right, bottom: pos.bottom }}
        >
          <div className="pr-group">
            {until
              ? `Awake until ${label}${scheduled ? ' · today’s set time' : ''}`
              : 'The Mac may sleep'}
          </div>
          <div className="awake-choices">
            {awakeChoices(new Date(now)).map((c) => (
              <button
                key={c.label}
                onClick={() => set(c.until)}
                title={`Keep it awake ${c.label.endsWith('h') ? `for ${c.label}` : `until ${c.label}`}`}
              >
                {c.label}
              </button>
            ))}
          </div>
          <form
            className="awake-custom"
            onSubmit={(e) => {
              e.preventDefault()
              setCustomTime()
            }}
          >
            <span>Until</span>
            <input type="time" value={custom} onChange={(e) => setCustom(e.target.value)} />
            <button type="submit" disabled={parseHm(custom) === null}>
              Set
            </button>
          </form>
          {until && (
            <button className="awake-sleep" onClick={() => set(null)}>
              Let it sleep now
            </button>
          )}
          <label
            className="awake-day"
            title="Off: the screen may turn off and lock while the Mac stays awake"
          >
            <input
              type="checkbox"
              checked={settings.awakeScreen}
              onChange={(e) =>
                void window.claudeTerm.setAppSettings({ awakeScreen: e.target.checked })
              }
            />
            <span>Keep the screen on too</span>
          </label>
          <div className="pr-group">Every day, keep it awake</div>
          {AWAKE_WEEK.map((day) => (
            <DayRow
              key={day}
              day={day}
              window={schedule[day] ?? null}
              onChange={(w) => setDay(day, w)}
            />
          ))}
          <div className="pr-note">
            Started or running inside these times, claude-term keeps the Mac awake until they end.
          </div>
        </div>
      )}
    </span>
  )
}
