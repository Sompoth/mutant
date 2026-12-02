/** Independent wall-clock deadlines. A delayed wake takes one current sample and skips missed slots. */
export function every(periodMs: number, run: (elapsedMs: number) => void) {
  let previous = performance.now()
  let deadline = previous + periodMs
  let active = true
  const wake = () => {
    const now = performance.now()
    if (now >= deadline) {
      const elapsed = now - previous
      previous = now
      run(elapsed)
      deadline += (1 + Math.floor((performance.now() - deadline) / periodMs)) * periodMs
    }
    if (active) timer = setTimeout(wake, Math.max(1, Math.ceil(deadline - performance.now())))
  }
  let timer = setTimeout(wake, Math.ceil(periodMs))
  return () => {
    active = false
    clearTimeout(timer)
  }
}
