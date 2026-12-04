import { expect, type Locator, type Page } from '@playwright/test'
import type { ObserverView } from '@mutant-io/shared'

/** A followed player can already occupy the free camera's center. Check the actual owner and pose. */
export async function verifyFollowedPlayers(viewer: Page, follow: Locator, camera: Locator) {
  for (const index of [1, 2]) {
    const owner = await follow.locator('option').nth(index).getAttribute('value')
    const response = viewer.waitForResponse((r) => {
      const url = new URL(r.url())
      return url.pathname.endsWith('/social/spectate') && url.searchParams.get('follow') === owner
    })
    await follow.selectOption({ index })
    const frame = (await (await response).json()) as ObserverView
    const cell = frame.cells.find((c) => c.owner === Number(owner))
    expect(cell).toBeDefined()
    expect(frame.x).toBeCloseTo(cell!.x, 5)
    expect(frame.y).toBeCloseTo(cell!.y, 5)
    await expect(camera).toHaveAttribute(
      'viewBox',
      [frame.x - 850, frame.y - 550, 1700, 1100].join(' '),
      { timeout: 20000 },
    )
  }
}
