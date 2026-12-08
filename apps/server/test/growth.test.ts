import { randomUUID } from 'node:crypto'
import { it, expect } from 'vitest'
import { growthRules } from '@mutant-io/game-config'
import { testDatabase } from './database.js'

it('raises priority with net completed spending in the server payment mode only', async () => {
  const db = await testDatabase()
  try {
    const account = await db.repo.authenticate(await db.repo.session())
    const order = async (mode: string, amount: number, status: string) => {
      const id = randomUUID()
      await db.sql`insert into payment_orders(id,account,product,entitlement_product,provider,mode,amount_minor,currency,status,created_at,updated_at)
        values(${id},${account},'crystals.pack-500','crystals.pack-500','stripe',${mode},${amount},'usd',${status},now(),now())`
      return id
    }
    expect((await db.repo.growth(db.sql, account)).priority).toBe(0)
    await order('sandbox', 1999, 'fulfilled')
    await order('sandbox', 4999, 'refunded')
    await order('sandbox', 9999, 'open')
    await order('live', 99_999, 'fulfilled')
    // Payments disabled: nothing counts.
    expect((await db.repo.growth(db.sql, account)).spentMinor).toBe(0)
    db.repo.paymentMode = 'sandbox'
    let growth = await db.repo.growth(db.sql, account)
    expect(growth.spentMinor).toBe(1999)
    expect(growth.priority).toBe(1)
    expect(growth.nextPriorityMinor).toBe(growthRules.priorityThresholdsMinor[1])
    const paid = await order('sandbox', 999, 'fulfilled')
    growth = await db.repo.growth(db.sql, account)
    expect(growth.priority).toBe(2)
    // A partial refund is subtracted.
    await db.sql`insert into payment_refunds(provider,mode,refund,order_id,amount_minor,currency,status,created_at,updated_at)
      values('stripe','sandbox','re_test',${paid},500,'usd','succeeded',now(),now())`
    growth = await db.repo.growth(db.sql, account)
    expect(growth.spentMinor).toBe(2498)
    expect(growth.cellMassLimit).toBe(
      growthRules.baseCellMassLimit + 2 * growthRules.cellMassPerPriority,
    )
    expect((await db.repo.profile(account)).growth?.priority).toBe(2)
    db.repo.paymentMode = 'live'
    expect((await db.repo.growth(db.sql, account)).priority).toBe(5)
  } finally {
    await db.close()
  }
})
