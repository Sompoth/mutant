import { afterEach, expect, it, vi } from 'vitest'
import { arenaCredential } from './account'

afterEach(() => {
  vi.unstubAllGlobals()
})

it('recovers a reserved admission after two transient losses without renewing or replacing the session', async () => {
  const fetchTicket = vi
    .fn()
    .mockRejectedValueOnce(new TypeError('connection lost'))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ ticket: 'authenticated-ticket' }))
  vi.stubGlobal('fetch', fetchTicket)
  await expect(arenaCredential(true)).resolves.toBe('authenticated-ticket')
  expect(fetchTicket.mock.calls.map(([url]) => url)).toEqual(
    Array(3).fill('/arena-net/account/ticket'),
  )
})

it('stops immediately on an expired identity and bounds repeated transport failures', async () => {
  const fetchTicket = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockRejectedValue(new TypeError('offline'))
  vi.stubGlobal('fetch', fetchTicket)
  await expect(arenaCredential(true)).rejects.toMatchObject({ status: 401 })
  expect(fetchTicket).toHaveBeenCalledTimes(1)
  await expect(arenaCredential(true)).rejects.toMatchObject({ status: 503 })
  expect(fetchTicket).toHaveBeenCalledTimes(4)
})
