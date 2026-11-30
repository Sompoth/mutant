/** Drive a fixed number of simulation ticks synchronously in replay and unit tests. */
export function runTicks<State>(
  initialState: State,
  count: number,
  step: (state: State) => State,
): State {
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new RangeError('Tick count must be a nonnegative safe integer.')
  }

  let state = initialState
  for (let tick = 0; tick < count; tick += 1) {
    state = step(state)
  }
  return state
}
