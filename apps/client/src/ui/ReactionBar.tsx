import { useState } from 'react'
import { reactionPacks } from '@mutant-io/shared'

/**
 * The emoji reactions of the current pack. F1–F10 send them and ` changes pack, so the bar
 * mainly teaches the keys and serves touch screens, where it starts collapsed.
 */
export function ReactionBar({
  pack,
  react,
  cycle,
}: {
  pack: number
  react: (slot: number) => void
  cycle: () => void
}) {
  const [open, setOpen] = useState(false)
  const current = reactionPacks[pack] ?? reactionPacks[0]!
  return (
    <nav className="reaction-bar" data-open={open} aria-label="Emoji reactions">
      <button
        type="button"
        className="reaction-toggle hud-panel"
        aria-expanded={open}
        aria-label={open ? 'Hide emoji reactions' : 'Show emoji reactions'}
        // A touch or click keeps the arena's keyboard focus, as on the reaction buttons.
        onPointerDown={(e) => e.preventDefault()}
        onClick={() => setOpen(!open)}
      >
        {current.entries[0]?.glyph}
      </button>
      <div className="reaction-list hud-panel">
        <button
          type="button"
          className="reaction-pack"
          aria-keyshortcuts="`"
          title="Next emoji pack (`)"
          onPointerDown={(e) => e.preventDefault()}
          onClick={cycle}
        >
          <span>{current.name}</span>
          <kbd>`</kbd>
        </button>
        <ul>
          {current.entries.map((entry, slot) => (
            <li key={entry.id}>
              <button
                type="button"
                aria-label={entry.label}
                aria-keyshortcuts={'F' + (slot + 1)}
                title={`${entry.label} (F${slot + 1})`}
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => react(slot)}
              >
                <span className="reaction-glyph" aria-hidden="true">
                  {entry.glyph}
                </span>
                <kbd aria-hidden="true">F{slot + 1}</kbd>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </nav>
  )
}
