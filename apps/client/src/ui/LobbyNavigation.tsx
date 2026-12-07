import type { FieldSection } from './FieldBook'
import { Icon, type IconName } from './Icons'
import type { ProgressPanel } from './LobbyRail'
const destinations = [
  ['Shop', 'shop', 'Shop'],
  ['Battle Pass', 'pass', 'Battle Pass'],
  ['Missions', 'mission', 'Missions'],
  ['Rankings', 'trophy', 'Leaderboards'],
  ['Friends', 'people', 'Friends'],
  ['Collection', 'box', 'Collection'],
  ['Profile', 'person', 'Player profile'],
  ['History', 'history', 'Match history'],
  ['Party', 'endless', 'Party management'],
  ['Clans', 'flag', 'Clans'],
] as const satisfies readonly (readonly [string, IconName, string])[]
export function LobbyNavigation({
  open,
  field,
  rankings,
}: {
  open: (p: ProgressPanel) => void
  field: (s: FieldSection) => void
  rankings: () => void
}) {
  return (
    <nav className="field-navigation" aria-label="Player hub">
      {destinations.map(([name, icon, label]) => (
        <button
          key={name}
          aria-label={label}
          title={label}
          onClick={() => {
            if (name === 'Rankings') rankings()
            else if (
              name === 'Shop' ||
              name === 'Battle Pass' ||
              name === 'Missions' ||
              name === 'Collection'
            )
              open(name)
            else field(name)
          }}
        >
          <Icon name={icon} size={20} />
          <span>{name}</span>
        </button>
      ))}
    </nav>
  )
}
