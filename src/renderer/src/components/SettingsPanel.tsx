import { useEffect, useState } from 'react'
import type {
  AppSettings,
  AppSettingsPatch,
  IntegrationStatus,
  NotifyEvent
} from '../../../shared/types'
import { describeUntil } from '../../../shared/awake'
import { useModalOverlay } from '../modal-overlay'
import { JiraConnectBar } from './ActivityOverview'
import { SpellToggle } from './SpellToggle'
import { VolumeControl } from './VolumeControl'

const EVENTS: { key: NotifyEvent; label: string; hint?: string }[] = [
  { key: 'prApproved', label: 'PR approved' },
  { key: 'prChanges', label: 'Changes requested on a PR' },
  { key: 'prComments', label: 'New PR comments', hint: 'your own replies count too' },
  { key: 'readyToMerge', label: 'PR ready to merge', hint: 'approved, green, nothing unpushed' },
  { key: 'prMerged', label: 'PR merged' },
  { key: 'reviewRequested', label: 'A PR asks for your review' },
  { key: 'ciFailed', label: 'Build failed' },
  { key: 'ciFixed', label: 'Build green again after a failure' },
  { key: 'e2eFailed', label: 'E2E test group failed', hint: 'AWS Device Farm' },
  { key: 'ticketMoved', label: 'Jira ticket moved', hint: 'by someone else' },
  {
    key: 'needsInput',
    label: 'Session needs input',
    hint: 'only while the app is in the background'
  }
]

function Toggle({
  on,
  onChange,
  label,
  hint,
  disabled
}: {
  on: boolean
  onChange: (on: boolean) => void
  label: string
  hint?: string
  disabled?: boolean
}): React.JSX.Element {
  return (
    <label className={`settings-row ${disabled ? 'settings-off' : ''}`}>
      <input
        type="checkbox"
        checked={on}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span>{label}</span>
      {hint && <span className="settings-hint">{hint}</span>}
    </label>
  )
}

function Service({
  name,
  ok,
  detail,
  howTo
}: {
  name: string
  ok: boolean
  detail?: string
  howTo: string
}): React.JSX.Element {
  return (
    <div className="settings-row">
      <span className={ok ? 'tone-green' : 'tone-dim'}>●</span>
      <span>{name}</span>
      <span className="settings-hint">{ok ? (detail ?? 'connected') : howTo}</span>
    </div>
  )
}

/** ⌘, — the app's switches in one place. Changes apply at once; tokens other
 *  than Jira's come from the login shell, so those rows only report. */
export function SettingsPanel({ onClose }: { onClose: () => void }): React.JSX.Element {
  const panelRef = useModalOverlay<HTMLDivElement>(onClose)
  const [s, setS] = useState<AppSettings | null>(null)
  const [svc, setSvc] = useState<IntegrationStatus | null>(null)
  const [testSent, setTestSent] = useState(false)

  useEffect(() => {
    void window.claudeTerm.appSettings().then(setS)
    void window.claudeTerm.integrations().then(setSvc)
    return window.claudeTerm.onAppSettings(setS)
  }, [])

  const set = (patch: AppSettingsPatch): void => {
    void window.claudeTerm.setAppSettings(patch).then(setS)
  }
  const notifyOff = !s?.notify.enabled
  const awakeUntil = s?.awakeUntil ?? null

  return (
    <div className="activity-backdrop" onMouseDown={onClose}>
      <div
        ref={panelRef}
        tabIndex={-1}
        className="activity-panel settings-panel"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="activity-head">
          <span className="activity-title">Settings</span>
          <button className="help-close" onClick={onClose} title="Close (Esc)">
            ×
          </button>
        </div>
        {s && (
          <div className="settings-body">
            <section>
              <h3>Notifications</h3>
              <Toggle
                on={s.notify.enabled}
                onChange={(enabled) => set({ notify: { enabled } })}
                label="Show notifications"
              />
              <Toggle
                on={s.notify.onlyWhenUnfocused}
                onChange={(onlyWhenUnfocused) => set({ notify: { onlyWhenUnfocused } })}
                label="Only while the app is in the background"
                disabled={notifyOff}
              />
              <Toggle
                on={s.notify.sound}
                onChange={(sound) => set({ notify: { sound } })}
                label="Play a sound"
                disabled={notifyOff}
              />
              <div className="settings-sub">
                {EVENTS.map((ev) => (
                  <Toggle
                    key={ev.key}
                    on={s.notify[ev.key]}
                    onChange={(on) => set({ notify: { [ev.key]: on } })}
                    label={ev.label}
                    hint={ev.hint}
                    disabled={notifyOff}
                  />
                ))}
              </div>
              <button
                className="settings-button"
                disabled={notifyOff}
                onClick={() => {
                  window.claudeTerm.testNotification()
                  setTestSent(true)
                }}
              >
                {testSent ? 'Sent — check the corner of your screen' : 'Send a test notification'}
              </button>
            </section>

            <section>
              <h3>Status &amp; Mission control</h3>
              <Toggle
                on={s.ciPolling}
                onChange={(ciPolling) => set({ ciPolling })}
                label="Poll CI for build state"
                hint="Jenkins, CircleCI, GitHub Actions, and e2e runs on AWS Device Farm"
              />
              <Toggle
                on={s.jiraTicketStatus}
                onChange={(jiraTicketStatus) => set({ jiraTicketStatus })}
                label="Show the branch ticket's Jira status"
                hint="without the Claude connection: reads the Jira token from the keychain, which may ask for your password"
              />
              <Toggle
                on={s.claudeRelay}
                onChange={(claudeRelay) => set({ claudeRelay })}
                label="Use Jira with Claude's own sign-in"
                hint="through a hidden Claude session — see Connections in the status bar"
              />
              <Toggle
                on={s.reviewQueue}
                onChange={(reviewQueue) => set({ reviewQueue })}
                label="Show PRs waiting on my review"
                hint="Mission control, every 5 minutes"
              />
              <Toggle
                on={s.boardWatch}
                onChange={(boardWatch) => set({ boardWatch })}
                label="Watch my open work in the background"
                hint="Work board items without a tab notify too, also while the board is closed"
              />
              <label className="settings-row">
                <span>Flag a PR&apos;d branch from</span>
                <input
                  type="number"
                  className="settings-number"
                  min={1}
                  max={500}
                  value={s.behindThreshold}
                  onChange={(e) => {
                    const n = Math.round(Number(e.target.value))
                    if (n >= 1) set({ behindThreshold: n })
                  }}
                />
                <span>commits behind main</span>
                <span className="settings-hint">as of the last fetch</span>
              </label>
            </section>

            <section>
              <h3>Windows &amp; tabs</h3>
              <Toggle
                on={s.promptBox}
                onChange={(promptBox) => set({ promptBox })}
                label="Type prompts in the prompt box"
                hint="off: type straight into Claude Code, with ⌘← ⌘→ ⌥← ⌥→ ⌘⌫ ⌥⌫ ⌘Z ⇧Enter as in a text field"
              />
              <Toggle
                on={s.tabKeysPerWindow}
                onChange={(tabKeysPerWindow) => set({ tabKeysPerWindow })}
                label="Tab shortcuts stay in their window"
                hint="⌘1–9, ⌘[ ⌘]"
              />
              <Toggle
                on={s.restoreWindowBounds}
                onChange={(restoreWindowBounds) => set({ restoreWindowBounds })}
                label="Restore window positions"
              />
              <Toggle
                on={!!awakeUntil}
                disabled={!awakeUntil}
                onChange={() => set({ awakeUntil: null })}
                label={
                  awakeUntil
                    ? `Keep the Mac awake until ${describeUntil(awakeUntil)}`
                    : 'Keep the Mac awake'
                }
                hint={
                  awakeUntil
                    ? 'untick to let it sleep now'
                    : 'set a time or daily times with the status bar’s clock, or /ct-awake 19:00'
                }
              />
              <div className="settings-row">
                <span>Spell check</span>
                <SpellToggle />
              </div>
              <div className="settings-row">
                <span>Notification volume</span>
                <VolumeControl />
              </div>
            </section>

            <section>
              <h3>Claude in the editor</h3>
              <label className="settings-row">
                <span>Edit selection with</span>
                <select
                  className="settings-number settings-select"
                  value={s.claudeEditModel}
                  onChange={(e) =>
                    set({ claudeEditModel: e.target.value as AppSettings['claudeEditModel'] })
                  }
                >
                  <option value="sonnet">Sonnet</option>
                  <option value="haiku">Haiku</option>
                </select>
                <span className="settings-hint">
                  Sonnet edits better (~2–3 s), Haiku answers faster (~1 s); completion always uses
                  Haiku
                </span>
              </label>
            </section>

            <section>
              <h3>Integrations</h3>
              {svc && (
                <>
                  <Service
                    name="Jira token"
                    ok={svc.jira.connected}
                    detail={svc.jira.connected ? svc.jira.email : undefined}
                    howTo="optional: only used while Claude can't reach Jira — connect below"
                  />
                  {svc.jira.connected ? (
                    <button
                      className="settings-button"
                      onClick={() =>
                        void window.claudeTerm.jiraDisconnect().then(() =>
                          setSvc({
                            ...svc,
                            jira: { ...svc.jira, connected: false, email: undefined }
                          })
                        )
                      }
                    >
                      Disconnect Jira
                    </button>
                  ) : (
                    <JiraConnectBar onConnected={(jira) => setSvc({ ...svc, jira })} />
                  )}
                  <Service
                    name="Bitbucket"
                    ok={svc.bitbucket}
                    howTo="export BITBUCKET_EMAIL and BITBUCKET_API_TOKEN in ~/.zshrc"
                  />
                  <Service
                    name="GitHub"
                    ok={!!svc.github}
                    detail={svc.github ?? undefined}
                    howTo="run gh auth login"
                  />
                  <Service
                    name="CircleCI"
                    ok={svc.circleci}
                    howTo="export CIRCLECI_TOKEN (User Settings → Personal API Tokens)"
                  />
                  <Service
                    name="AWS Device Farm"
                    ok={svc.devicefarm}
                    howTo="export AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY (Device Farm read access)"
                  />
                  <Service
                    name="Jenkins"
                    ok={svc.jenkins}
                    detail="token set"
                    howTo="optional: export JENKINS_USER and JENKINS_API_TOKEN, or the dev-build plugin's DEV_BUILD_JENKINS_…"
                  />
                  <div className="settings-hint settings-note">
                    Shell tokens are read when the app starts — restart it after changing one.
                  </div>
                </>
              )}
            </section>
          </div>
        )}
      </div>
    </div>
  )
}
