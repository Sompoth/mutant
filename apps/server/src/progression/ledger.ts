import type { TransactionSql } from 'postgres'

export async function changeBalance(
  tx: TransactionSql,
  account: string,
  currency: 'coins' | 'crystals',
  amount: number,
  reason: string,
  source: string,
) {
  if (!amount) return
  const added =
    await tx`insert into currency_ledger(account,currency,amount,reason,source_event,idempotency_key)
    values (${account},${currency},${amount},${reason},${source},${reason + '/' + source})
    on conflict (account,idempotency_key) do nothing returning entry`
  if (added.length)
    await tx`update profiles set ${tx(currency)}=${tx(currency)}+${amount} where id=${account}`
}
