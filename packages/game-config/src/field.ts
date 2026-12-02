/** Contract eligibility is checked against connected living owners on the host. */
export const bountyRules = Object.freeze({
  minimumHumans: 3,
  minimumMass: 240,
  minimumLifeSeconds: 30,
  minimumFood: 8,
  durationSeconds: 60,
  cooldownSeconds: 45,
  survivalFood: 5,
  gridDivisions: 12,
})
export const fieldRewards = {
  'bounty-hunt': { xp: 32, coins: 8 },
  'bounty-survive': { xp: 16, coins: 4 },
  revenge: { xp: 8, coins: 2 },
} as const
export type FieldReward = keyof typeof fieldRewards
export const fieldLimits = Object.freeze({ dailyGrants: 4, maxLifeGrants: 4 })

export const combatRules = Object.freeze({
  multiKillSeconds: 7,
  escapeThreatRadius: 460,
  escapeClearRadius: 600,
  pursuitSeconds: 2,
  escapeClearSeconds: 3,
  escapeWindowSeconds: 12,
  escapeCooldownSeconds: 30,
  approachSpeed: 12,
})
