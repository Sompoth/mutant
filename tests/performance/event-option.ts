import { isWorldEventKind, worldEventKinds } from '@mutant-io/game-config'

export function requestedWorldEvent(args: readonly string[]) {
  const value = args.find((arg) => arg.startsWith('--event='))?.slice('--event='.length)
  if (value === undefined || isWorldEventKind(value)) return value
  throw Error('Choose --event from ' + worldEventKinds.join(', '))
}
