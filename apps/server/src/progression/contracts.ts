import type { Appearance, Species } from '@mutant-io/game-config'
import type { GuestProfile } from '@mutant-io/shared'

export class AccountError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}
export interface LifeReceipt {
  id: string
  account: string
  endedAt: Date
  seconds: number
  food: number
  humans: number
  bots: number
  peak: number
  rank: number | null
  events: number
  species: Species[]
}
export interface Admission {
  account: string
  appearance: Appearance
}
export interface ProgressRepository {
  session(secret?: string): Promise<string>
  authenticate(secret: string | undefined): Promise<string>
  logout(secret: string): Promise<string | undefined>
  ticket(account: string, secret: string): Promise<string>
  admit(ticket: string): Promise<Admission>
  profile(account: string): Promise<GuestProfile>
  buy(account: string, item: string): Promise<void>
  equip(account: string, item: string, clear: boolean): Promise<Appearance>
  claim(account: string, day: string, mission: string): Promise<void>
  grantCrystals(account: string): Promise<void>
  record(life: LifeReceipt): Promise<void>
}
