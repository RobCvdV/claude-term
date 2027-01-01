import { createServer, type Server } from 'http'
import { networkInterfaces } from 'os'
import { WebSocketServer, type WebSocket } from 'ws'
import {
  MAX_IMAGE_FRAME_CHARS,
  parseClientFrame,
  PROTOCOL_VERSION,
  type ClientFrame,
  type CompanionErrorCode,
  type CompanionSession,
  type ServerFrame
} from 'claude-term-protocol'
import { bindAddresses } from './bind-address'
import { DeviceRegistry, newNonce, verifySignature } from './devices'
import { Pairing } from './pairing'

/** A socket that has not proved who it is gets this long, then it is dropped. */
export const AUTH_GRACE_MS = 10_000
/** A client sending faster than this is not a phone; drop it. */
export const FRAME_BUDGET = 200
export const FRAME_WINDOW_MS = 10_000

/** a prompt with its pictures, which are plain ASCII; its text may take more bytes than chars */
const MAX_PAYLOAD = MAX_IMAGE_FRAME_CHARS + 256 * 1024
/** nobody unknown gets to send a large frame */
const MAX_ANONYMOUS_BYTES = 64 * 1024

interface Client {
  socket: WebSocket
  nonce: string
  deviceId: string | null
  name: string
  /** the device is on screen, looking at this tab — suppresses its push */
  foreground: boolean
  foregroundTab: string | null
  authTimer: NodeJS.Timeout | null
  frames: number
  windowStart: number
}

export interface CompanionServerDeps {
  devices: DeviceRegistry
  pairing: Pairing
  hostName: string
  /** The session list to hand a device the moment it authenticates. */
  sessions?: () => CompanionSession[]
  /** Overridable for tests; how long a socket may stay anonymous. */
  authGraceMs?: number
  /**
   * Asked before a newly paired key is trusted. The pairing code already proves
   * the person scanning can see this screen; this is the second pair of eyes.
   */
  confirmPairing?: (name: string) => Promise<boolean>
  /** How often to look for a tailnet address that came or went; 0 = never. */
  rebindMs?: number
}

/** Tailscale can come up after the app does; this is how soon a phone can reach it. */
export const REBIND_MS = 15_000

/**
 * The companion transport.
 *
 * Binds to loopback and the tailnet address only — never 0.0.0.0 — so nothing on
 * the local network can reach it. Confidentiality and host authentication come
 * from WireGuard; this layer answers "which of my devices is this, and is the
 * request fresh?" with an Ed25519 challenge/response. No bearer token is ever
 * put on the wire.
 */
export class CompanionServer {
  private servers = new Map<string, Server>()
  private wss: WebSocketServer | null = null
  private clients = new Set<Client>()
  private stopped = false
  private rebindTimer: NodeJS.Timeout | null = null
  private rebinding: Promise<void> | null = null
  private bindFailed = new Set<string>()

  port = 0
  addresses: string[] = []

  /** Set by the hub: a device finished authenticating. */
  onReady: (deviceId: string, name: string) => void = () => {}
  /** Set by the hub: an authenticated frame arrived. */
  onFrame: (deviceId: string, frame: ClientFrame) => void = () => {}
  /** Set by the hub: the number of authenticated devices changed. */
  onPresence: (count: number) => void = () => {}
  /** Set by the hub: this device's socket is gone (so drop what it was following). */
  onGone: (deviceId: string) => void = () => {}

  constructor(private readonly deps: CompanionServerDeps) {}

  async start(preferredPort = 0): Promise<void> {
    this.stopped = false
    this.wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD })

    // One listener per allowed address, sharing a single WebSocket server, so
    // "loopback + tailnet and nothing else" is enforced by the bind itself.
    let port = preferredPort
    for (const address of bindAddresses(networkInterfaces())) {
      const server = this.newServer()
      try {
        port = await listen(server, port, address)
      } catch {
        // The persisted port is taken on this interface (another instance, or a
        // stale binding). Fall back to an ephemeral one and keep going.
        port = await listen(server, 0, address)
      }
      this.servers.set(address, server)
    }
    this.port = port
    this.addresses = [...this.servers.keys()]

    const every = this.deps.rebindMs ?? REBIND_MS
    if (every > 0) {
      this.rebindTimer = setInterval(() => void this.rebind(), every)
      this.rebindTimer.unref()
    }
  }

  /** Listen on a tailnet address that appeared since start, and let go of one that left. */
  rebind(): Promise<void> {
    this.rebinding ??= this.applyAddresses().finally(() => (this.rebinding = null))
    return this.rebinding
  }

  private async applyAddresses(): Promise<void> {
    if (this.stopped || !this.wss) return
    const wanted = new Set(bindAddresses(networkInterfaces()))
    for (const [address, server] of this.servers) {
      if (wanted.has(address)) continue
      server.close()
      this.servers.delete(address)
    }
    for (const address of wanted) {
      if (this.servers.has(address)) continue
      const server = this.newServer()
      try {
        // The same port a paired phone already knows; if it is taken, try again next round.
        await listen(server, this.port, address)
      } catch (err) {
        if (!this.bindFailed.has(address))
          console.error(`[companion] could not listen on ${address}:${this.port}:`, err)
        this.bindFailed.add(address)
        continue
      }
      this.bindFailed.delete(address)
      if (this.stopped) {
        server.close()
        return
      }
      this.servers.set(address, server)
    }
    this.addresses = [...this.servers.keys()]
  }

  private newServer(): Server {
    const server = createServer((_req, res) => res.writeHead(404).end())
    server.on('upgrade', (req, socket, head) => {
      this.wss?.handleUpgrade(req, socket, head, (ws) => this.accept(ws))
    })
    return server
  }

  stop(): void {
    this.stopped = true
    if (this.rebindTimer) clearInterval(this.rebindTimer)
    this.rebindTimer = null
    for (const client of [...this.clients]) this.drop(client)
    this.wss?.close()
    for (const server of this.servers.values()) server.close()
    this.servers.clear()
    this.addresses = []
    this.wss = null
  }

  /** Devices currently authenticated — what `canPark` is decided from. */
  authenticatedCount(): number {
    return [...this.clients].filter((c) => c.deviceId).length
  }

  broadcast(frame: ServerFrame): void {
    for (const client of this.clients) {
      if (client.deviceId) this.write(client, frame)
    }
  }

  /** Connected devices with this very tab on screen — the ones a push about it
   *  would tell nothing new. Everyone else is a push target, including devices
   *  with no socket at all, which is why this reports the watchers rather than
   *  the targets (see CompanionHub.maybeNotify). */
  attentiveDevices(tabId: string): Set<string> {
    const seen = new Set<string>()
    for (const client of this.clients) {
      if (!client.deviceId) continue
      if (client.foreground && client.foregroundTab === tabId) seen.add(client.deviceId)
    }
    return seen
  }

  private accept(socket: WebSocket): void {
    if (this.stopped) {
      socket.close()
      return
    }
    const client: Client = {
      socket,
      nonce: newNonce(),
      deviceId: null,
      name: '',
      foreground: false,
      foregroundTab: null,
      authTimer: null,
      frames: 0,
      windowStart: Date.now()
    }
    this.clients.add(client)
    client.authTimer = setTimeout(() => {
      if (!client.deviceId) this.drop(client)
    }, this.deps.authGraceMs ?? AUTH_GRACE_MS)

    socket.on('message', (data) => void this.onMessage(client, data.toString()))
    socket.on('close', () => this.forget(client))
    socket.on('error', () => this.drop(client))

    this.write(client, {
      type: 'challenge',
      protocol: PROTOCOL_VERSION,
      nonce: client.nonce,
      hostName: this.deps.hostName,
      // tells a device whether to offer "scan a code" or just reconnect
      paired: this.deps.devices.list().length > 0
    })
  }

  private async onMessage(client: Client, raw: string): Promise<void> {
    if (!this.overBudget(client)) return
    if (!client.deviceId && raw.length > MAX_ANONYMOUS_BYTES) return this.drop(client)
    const frame = parseClientFrame(raw)
    if (!frame) {
      this.fail(client, 'malformed', 'unrecognised frame')
      return
    }
    if (frame.type === 'ping') {
      this.write(client, { type: 'pong' })
      return
    }
    if (!client.deviceId) {
      if (frame.type === 'pair') await this.handlePair(client, frame)
      else if (frame.type === 'auth') this.handleAuth(client, frame)
      else this.fail(client, 'unauthenticated', 'authenticate first')
      return
    }
    if (frame.type === 'appState') {
      client.foreground = frame.foreground
      client.foregroundTab = frame.tabId ?? null
      return
    }
    // `pair`/`auth` on an established socket is meaningless; ignore rather than
    // letting a device swap identity mid-connection.
    if (frame.type === 'pair' || frame.type === 'auth') return
    this.onFrame(client.deviceId, frame)
  }

  private handleAuth(client: Client, frame: Extract<ClientFrame, { type: 'auth' }>): void {
    if (frame.protocol !== PROTOCOL_VERSION) {
      this.fail(client, 'protocol', `host speaks protocol ${PROTOCOL_VERSION}`)
      return
    }
    const device = this.deps.devices.authenticate(frame.deviceId, client.nonce, frame.signature)
    if (!device) {
      // Deliberately one message for "no such device" and "bad signature": which
      // it was is not a stranger's business.
      this.fail(client, 'bad-signature', 'authentication failed')
      return
    }
    this.deps.devices.touch(device.deviceId, frame.pushToken)
    this.establish(client, device.deviceId, device.name)
  }

  private async handlePair(
    client: Client,
    frame: Extract<ClientFrame, { type: 'pair' }>
  ): Promise<void> {
    if (frame.protocol !== PROTOCOL_VERSION) {
      this.fail(client, 'protocol', `host speaks protocol ${PROTOCOL_VERSION}`)
      return
    }
    // Prove possession of the key being enrolled *before* spending the code, so
    // a malformed attempt cannot burn a valid offer.
    if (!verifySignature(frame.publicKey, client.nonce, frame.deviceId, frame.signature)) {
      this.fail(client, 'bad-signature', 'key does not match the signature')
      return
    }
    if (!this.deps.pairing.redeem(frame.code)) {
      this.fail(client, 'bad-pairing-code', 'that code is not valid')
      return
    }
    // The code is spent and the key is proven, so the only thing left is a human
    // clicking a dialog. Stop the anonymous-socket timer before waiting on that:
    // a person takes longer than a handshake, and dropping them mid-decision is
    // how this looked like "pairing silently fails".
    this.holdOpen(client)
    const confirm = this.deps.confirmPairing ?? (async (): Promise<boolean> => true)
    if (!(await confirm(frame.name))) {
      this.fail(client, 'bad-pairing-code', 'pairing was declined on the host')
      return
    }
    const device = this.deps.devices.add({
      deviceId: frame.deviceId,
      name: frame.name,
      publicKey: frame.publicKey,
      ...(frame.pushToken ? { pushToken: frame.pushToken } : {})
    })
    this.establish(client, device.deviceId, device.name)
  }

  /** Stop counting this socket as anonymous, without authenticating it yet. */
  private holdOpen(client: Client): void {
    if (client.authTimer) clearTimeout(client.authTimer)
    client.authTimer = null
  }

  private establish(client: Client, deviceId: string, name: string): void {
    // One connection per device: a reconnect supersedes whatever came before,
    // which is what a phone waking from sleep looks like.
    for (const other of [...this.clients]) {
      if (other !== client && other.deviceId === deviceId) this.drop(other)
    }
    client.deviceId = deviceId
    client.name = name
    this.holdOpen(client)
    this.write(client, {
      type: 'ready',
      deviceId,
      name,
      sessions: this.deps.sessions?.() ?? [],
      takesImages: true,
      closesTabs: true
    })
    this.onReady(deviceId, name)
    this.onPresence(this.authenticatedCount())
  }

  private overBudget(client: Client): boolean {
    const now = Date.now()
    if (now - client.windowStart > FRAME_WINDOW_MS) {
      client.windowStart = now
      client.frames = 0
    }
    if (++client.frames > FRAME_BUDGET) {
      this.drop(client)
      return false
    }
    return true
  }

  private write(client: Client, frame: ServerFrame): void {
    if (client.socket.readyState !== 1) return
    try {
      client.socket.send(JSON.stringify(frame))
    } catch {
      /* the socket went away between the check and the send */
    }
  }

  /** Cut a device off immediately — used the moment it is revoked. It is told
   *  why first: a socket that simply vanishes leaves the phone sitting on a
   *  session it can no longer drive, with every tap silently going nowhere.
   *  'unauthenticated' is the truth of it — the key is no longer trusted. */
  dropDevice(deviceId: string): void {
    for (const client of [...this.clients]) {
      if (client.deviceId !== deviceId) continue
      this.fail(client, 'unauthenticated', 'this Mac revoked this phone — pair it again')
    }
  }

  sendTo(deviceId: string, frame: ServerFrame): void {
    for (const client of this.clients) {
      if (client.deviceId === deviceId) this.write(client, frame)
    }
  }

  private fail(client: Client, code: CompanionErrorCode, message: string): void {
    this.write(client, { type: 'error', code, message })
    this.drop(client)
  }

  private drop(client: Client): void {
    try {
      client.socket.close()
    } catch {
      /* already gone */
    }
    this.forget(client)
  }

  private forget(client: Client): void {
    if (client.authTimer) clearTimeout(client.authTimer)
    const deviceId = client.deviceId
    if (!this.clients.delete(client)) return
    if (deviceId === null) return
    // A reconnect supersedes the old socket, so only report the device as gone
    // once nothing is holding it any more.
    if (![...this.clients].some((c) => c.deviceId === deviceId)) this.onGone(deviceId)
    this.onPresence(this.authenticatedCount())
  }
}

function listen(server: Server, port: number, address: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (err: Error): void => reject(err)
    server.once('error', onError)
    server.listen(port, address, () => {
      server.removeListener('error', onError)
      const addr = server.address()
      resolve(addr && typeof addr === 'object' ? addr.port : port)
    })
  })
}
