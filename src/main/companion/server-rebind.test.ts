import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import WebSocket from 'ws'
import { DeviceRegistry } from './devices'
import { Pairing } from './pairing'
import { CompanionServer } from './server'

// ::1 stands in for the tailnet address, which a test machine may not have.
const allowed = vi.hoisted(() => ({ list: ['127.0.0.1'] }))
vi.mock('./bind-address', () => ({ bindAddresses: () => [...allowed.list] }))

let dir: string
let server: CompanionServer

function reaches(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://${host}:${port}`)
    ws.once('message', () => {
      ws.close()
      resolve(true)
    })
    ws.once('error', () => resolve(false))
  })
}

beforeEach(async () => {
  allowed.list = ['127.0.0.1']
  dir = mkdtempSync(join(tmpdir(), 'ct-rebind-'))
  server = new CompanionServer({
    devices: new DeviceRegistry(() => join(dir, 'devices.json')),
    pairing: new Pairing(),
    hostName: 'test-host',
    rebindMs: 0
  })
  await server.start(0)
})

afterEach(() => {
  server.stop()
  rmSync(dir, { recursive: true, force: true })
})

describe('CompanionServer rebind', () => {
  it('starts listening on an address that appears after start, on the same port', async () => {
    expect(await reaches('[::1]', server.port)).toBe(false)
    allowed.list = ['127.0.0.1', '::1']
    await server.rebind()
    expect(server.addresses).toEqual(['127.0.0.1', '::1'])
    expect(await reaches('[::1]', server.port)).toBe(true)
    expect(await reaches('127.0.0.1', server.port)).toBe(true)
  })

  it('lets go of an address that went away', async () => {
    allowed.list = ['127.0.0.1', '::1']
    await server.rebind()
    allowed.list = ['127.0.0.1']
    await server.rebind()
    expect(server.addresses).toEqual(['127.0.0.1'])
    expect(await reaches('[::1]', server.port)).toBe(false)
  })

  it('keeps going when an address cannot be bound, tries it again later, and logs it once', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    allowed.list = ['127.0.0.1', '100.100.100.100']
    await server.rebind()
    expect(server.addresses).toEqual(['127.0.0.1'])
    await server.rebind()
    expect(server.addresses).toEqual(['127.0.0.1'])
    expect(error).toHaveBeenCalledOnce()
    error.mockRestore()
  })

  it('does nothing once stopped', async () => {
    server.stop()
    allowed.list = ['127.0.0.1', '::1']
    await server.rebind()
    expect(server.addresses).toEqual([])
  })
})
