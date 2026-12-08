import { useCallback, useEffect, useState } from 'react'
import { get, post, when } from './api'

interface ClanLogoRow {
  id: string
  clan: string | null
  number: number | null
  uploader: string | null
  uploadedAt: string
  bannedAt: string | null
  reason: string | null
}

/** Custom clan logos appear without approval. Moderators review them here and ban offensive ones. */
export function ClanLogos() {
  const [rows, setRows] = useState<ClanLogoRow[] | null>(null)
  const [error, setError] = useState('')
  const load = useCallback(() => {
    get<ClanLogoRow[]>('clan-logos').then(setRows, (e: Error) => setError(e.message))
  }, [])
  useEffect(load, [load])
  const ban = async (id: string) => {
    const reason = window.prompt('Why is this logo banned? Members see the clan name instead.')
    if (!reason?.trim()) return
    setError('')
    await post('clan-logo/ban', { id, reason }).then(load, (e: Error) => setError(e.message))
  }
  return (
    <section aria-label="Clan logos">
      {error && <p role="alert">{error}</p>}
      {!rows ? (
        <p role="status">Loading clan logos…</p>
      ) : rows.length ? (
        <table>
          <thead>
            <tr>
              <th>Logo</th>
              <th>Clan</th>
              <th>Uploaded by</th>
              <th>Uploaded</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>
                  {r.bannedAt ? (
                    '—'
                  ) : (
                    <img
                      src={'/arena-net/social/clan-logo/' + r.id}
                      alt={'Logo of ' + (r.clan ?? 'a disbanded clan')}
                      width={48}
                      height={48}
                    />
                  )}
                </td>
                <td>
                  {r.clan ?? 'Disbanded'}
                  {r.number !== null && ' · #' + r.number}
                </td>
                <td>{r.uploader ?? '—'}</td>
                <td>{when(r.uploadedAt)}</td>
                <td className="row-actions">
                  {r.bannedAt ? (
                    <span>
                      Banned {when(r.bannedAt)}: {r.reason}
                    </span>
                  ) : (
                    <button className="danger" onClick={() => void ban(r.id)}>
                      Ban logo
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="empty">No custom clan logos yet.</p>
      )}
    </section>
  )
}
