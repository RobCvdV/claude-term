import { Fragment, useEffect, useState } from 'react'
import type { RelayCall, RelayView } from '../../../shared/relay'
import type { IntegrationStatus } from '../../../shared/types'
import { WINDOW_KIND } from '../../../shared/window-titles'
import { relayLabel, relayTone } from '../relay-status'

const time = (ms: number): string => new Date(ms).toLocaleTimeString('nl-NL')

const CALL_TONE: Record<RelayCall['state'], string> = {
  running: 'tone-blue',
  ok: 'tone-green',
  failed: 'tone-red',
  refused: 'tone-orange'
}

/** The services claude-term calls itself, and whether it has a login for them. */
function direct(svc: IntegrationStatus): { name: string; ok: boolean }[] {
  return [
    { name: 'Bitbucket', ok: svc.bitbucket },
    { name: 'GitHub', ok: !!svc.github },
    { name: 'Jenkins', ok: svc.jenkins },
    { name: 'CircleCI', ok: svc.circleci },
    { name: 'AWS Device Farm', ok: svc.devicefarm }
  ]
}

/** What goes through the hidden Claude session: its state, and every call as it happens. */
export function ConnectionsWindow(): React.JSX.Element {
  const [view, setView] = useState<RelayView>({ state: 'idle', message: null, calls: [] })
  const [svc, setSvc] = useState<IntegrationStatus | null>(null)
  const [open, setOpen] = useState<{ id: number; answer: string | null } | null>(null)

  useEffect(() => {
    document.title = WINDOW_KIND.connections
    void window.claudeTerm.relayView().then(setView)
    void window.claudeTerm.integrations().then(setSvc)
    return window.claudeTerm.onRelayView(setView)
  }, [])

  const toggle = (id: number): void => {
    if (open?.id === id) return setOpen(null)
    void window.claudeTerm.relayAnswer(id).then((answer) => setOpen({ id, answer }))
  }
  const paused = view.state === 'off'

  return (
    <div className="mission-window">
      <div className="mission-panel">
        <div className="activity-head">
          <span className="activity-title">Connections</span>
          <span className={relayTone(view.state)}>●</span>
          <span className="connections-state">Claude: {relayLabel(view)}</span>
          <button
            className="range-btn"
            title={
              paused
                ? 'Use Jira through Claude Code again'
                : 'Stop the hidden session; Jira is used with the API token, if you connected one'
            }
            onClick={() => void window.claudeTerm.setAppSettings({ claudeRelay: paused })}
          >
            {paused ? 'Resume' : 'Pause'}
          </button>
          <button
            className="range-btn"
            disabled={paused}
            title="Start the hidden session again, for example after signing in with /mcp"
            onClick={() => window.claudeTerm.restartRelay()}
          >
            Restart
          </button>
        </div>
        <div className="connections-about dim">
          A hidden Claude Code session uses Jira with Claude&apos;s own sign-in. It can look things
          up, book hours, and move or assign a ticket when you ask for that; no model sees the calls
          or the answers.
          {view.state === 'signin' && (
            <div className="tone-orange">
              Run <code>/mcp</code> in a Claude session to sign in to Atlassian, then Restart.
            </div>
          )}
          {svc && (
            <div>
              Called directly:{' '}
              {direct(svc).map((s) => (
                <span key={s.name} className="connections-direct">
                  <span className={`ci-dot ${s.ok ? 'tone-green' : 'tone-dim'}`}>●</span>
                  {s.name}
                </span>
              ))}
            </div>
          )}
        </div>
        <div className="connections-log">
          {view.calls.length === 0 && <div className="dim">No calls yet.</div>}
          {view.calls.length > 0 && (
            <table>
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Asked by</th>
                  <th>Via</th>
                  <th>Call</th>
                  <th>Took</th>
                  <th>Result</th>
                </tr>
              </thead>
              <tbody>
                {view.calls.map((c) => (
                  <Fragment key={c.id}>
                    <tr className="connections-call" onClick={() => toggle(c.id)}>
                      <td>{time(c.at)}</td>
                      <td>{c.who}</td>
                      <td>{c.via === 'claude' ? 'Claude' : 'API token'}</td>
                      <td title={c.detail}>
                        {c.what}
                        {c.change && <span className="tone-orange"> · change</span>}
                        <div className="dim connections-detail">{c.detail}</div>
                      </td>
                      <td>{c.ms === null ? '…' : `${c.ms} ms`}</td>
                      <td className={CALL_TONE[c.state]}>
                        {c.state === 'refused' ? 'refused: ' : ''}
                        {c.result ?? c.state}
                      </td>
                    </tr>
                    {open?.id === c.id && (
                      <tr>
                        <td colSpan={6}>
                          <pre className="connections-answer">
                            {c.detail}
                            {'\n\n'}
                            {open.answer ?? '(no answer kept)'}
                          </pre>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  )
}
