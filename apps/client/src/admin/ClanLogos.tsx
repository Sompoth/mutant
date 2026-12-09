import { useCallback, useEffect, useState } from 'react'
import { clanLogos } from '@mutant-io/game-config'
import { logoPng } from '../ui/social/logo-png'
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

interface ArtRow {
  id: string
  label: string
  price: number
  enabled: boolean
  sold: number
  createdAt: string
}

/** Catalog art and the review of custom uploads. */
export function ClanLogos() {
  return (
    <>
      <LogoCatalog />
      <UploadReview />
    </>
  )
}

/**
 * Admin art that clan leaders buy with crystals, next to the built-in emoji logos. The browser
 * re-encodes the file as a 128 × 128 PNG and the server checks it like a player upload.
 */
function LogoCatalog() {
  const [rows, setRows] = useState<ArtRow[] | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState<string | null>(null)
  const load = useCallback(() => {
    get<ArtRow[]>('clan-logo-art').then(setRows, (e: Error) => setError(e.message))
  }, [])
  useEffect(load, [load])
  const act = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await work()
      setNotice(done)
      load()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed.')
    } finally {
      setBusy(false)
    }
  }
  const edit = (row: ArtRow, changes: Partial<Pick<ArtRow, 'label' | 'price' | 'enabled'>>) =>
    act(() => post('clan-logo-art/edit', { id: row.id, ...changes }), 'Logo updated.')
  return (
    <section aria-label="Clan logo catalog" className="panel">
      <h2>Logo catalog</h2>
      <p>
        Clan leaders buy these with crystals, alongside {clanLogos.length} built-in emoji logos.
        Retiring a logo stops sales; clans that own it keep showing it. A new price applies to later
        purchases only.
      </p>
      <form
        className="filters"
        aria-label="Add a clan logo"
        onSubmit={(e) => {
          e.preventDefault()
          const form = e.currentTarget,
            data = new FormData(form),
            file = data.get('image')
          if (!(file instanceof File) || !file.size) return setError('Choose an image.')
          void act(async () => {
            const image = await logoPng(file)
            await post('clan-logo-art/add', {
              label: String(data.get('label') ?? ''),
              price: Number(data.get('price')),
              image,
            })
            form.reset()
            setPreview(null)
          }, 'Logo added to the catalog.')
        }}
      >
        <label>
          Image
          <input
            name="image"
            type="file"
            required
            accept="image/png,image/jpeg,image/webp"
            onChange={(e) => {
              const file = e.currentTarget.files?.[0]
              setPreview((old) => {
                if (old) URL.revokeObjectURL(old)
                return file ? URL.createObjectURL(file) : null
              })
            }}
          />
        </label>
        {preview && <img src={preview} alt="Chosen logo" width={48} height={48} />}
        <label>
          Name
          <input name="label" required maxLength={32} placeholder="Phoenix" />
        </label>
        <label>
          Price (crystals)
          <input name="price" type="number" required min={1} max={100000} step={1} />
        </label>
        <button disabled={busy}>Add logo</button>
      </form>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {!rows ? (
        <p role="status">Loading logo catalog…</p>
      ) : rows.length ? (
        <table>
          <thead>
            <tr>
              <th>Logo</th>
              <th>Name</th>
              <th>Price</th>
              <th>Sold</th>
              <th>Added</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>
                  <img src={'/arena-net/social/clan-logo/' + r.id} alt="" width={48} height={48} />
                </td>
                <td>{r.label}</td>
                <td>{r.price} 💎</td>
                <td>{r.sold}</td>
                <td>{when(r.createdAt)}</td>
                <td className="row-actions">
                  <span>{r.enabled ? 'On sale' : 'Retired'}</span>
                  <button
                    disabled={busy}
                    onClick={() => {
                      const label = window.prompt('Logo name', r.label)
                      if (label !== null && label.trim() !== r.label) void edit(r, { label })
                    }}
                  >
                    Rename
                  </button>
                  <button
                    disabled={busy}
                    onClick={() => {
                      const value = window.prompt('Price in crystals', String(r.price))
                      if (value !== null && Number(value) !== r.price)
                        void edit(r, { price: Number(value) })
                    }}
                  >
                    Change price
                  </button>
                  <button
                    disabled={busy}
                    className={r.enabled ? 'danger' : undefined}
                    onClick={() => void edit(r, { enabled: !r.enabled })}
                  >
                    {r.enabled ? 'Retire' : 'Put on sale'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="empty">No catalog logos uploaded yet.</p>
      )}
    </section>
  )
}

/** Custom clan logos appear without approval. Moderators review them here and ban offensive ones. */
function UploadReview() {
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
    <section aria-label="Custom clan logo uploads" className="panel">
      <h2>Custom uploads</h2>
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
