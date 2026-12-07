import type { DirectoryView, LobbyAccount } from '@mutant-io/shared'
import { roadmap, type RoadmapStatus } from '../game/roadmap'

const sections: readonly [string, RoadmapStatus[]][] = [
  ['Live now', ['live', 'preview']],
  ['Coming soon', ['soon', 'checking']],
]
const badge: Record<RoadmapStatus, string> = {
  live: 'Live',
  preview: 'Unrated preview',
  soon: 'Coming soon',
  checking: 'Checking…',
}

export function Roadmap({
  directory,
  account,
}: {
  directory: DirectoryView | null | undefined
  account: LobbyAccount | null
}) {
  const items = roadmap(directory, account)
  return (
    <div className="roadmap">
      <p>What you can play today, and what is on the way.</p>
      {sections.map(([title, statuses]) => {
        const shown = items.filter((i) => statuses.includes(i.status))
        return shown.length ? (
          <section key={title} aria-label={title}>
            <h3>{title}</h3>
            <ul>
              {shown.map((item) => (
                <li key={item.name} className={'roadmap-' + item.status}>
                  <i aria-hidden="true" />
                  <div>
                    <strong>{item.name}</strong>
                    <span>{item.detail}</span>
                  </div>
                  <em>{badge[item.status]}</em>
                </li>
              ))}
            </ul>
          </section>
        ) : null
      })}
    </div>
  )
}
