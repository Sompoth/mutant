import { policyPages, type PolicyPage } from '@mutant-io/shared'

/**
 * Links to the commercial policy pages. They open in a new tab so a game, a shop visit or a
 * purchase confirmation is not lost by reading them.
 */
export function PolicyLinks({
  pages = policyPages.map((p) => p.id),
  label = 'Policies',
  className = 'policy-links',
}: {
  pages?: readonly PolicyPage[]
  label?: string
  className?: string
}) {
  return (
    <nav className={className} aria-label={label}>
      {policyPages
        .filter((p) => pages.includes(p.id))
        .map((p) => (
          <a key={p.id} href={p.path} target="_blank" rel="noopener">
            {p.title}
          </a>
        ))}
    </nav>
  )
}
