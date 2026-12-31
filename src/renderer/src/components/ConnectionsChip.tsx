import { useEffect, useState } from 'react'
import type { RelayStatus } from '../../../shared/relay'
import { relayLabel, relayTone } from '../relay-status'

/** Status bar: how the hidden Claude connection is doing; a click opens its window. */
export function ConnectionsChip(): React.JSX.Element | null {
  const [status, setStatus] = useState<RelayStatus | null>(null)

  useEffect(() => {
    void window.claudeTerm.relayStatus().then(setStatus)
    return window.claudeTerm.onRelayStatus(setStatus)
  }, [])

  if (!status) return null
  return (
    <button
      className="stat-link dim"
      onClick={() => window.claudeTerm.openConnections()}
      title={`Claude connection: ${relayLabel(status)} — click for every lookup it made`}
    >
      <span className={`ci-dot ${relayTone(status.state)}`}>●</span>
      Connections
    </button>
  )
}
