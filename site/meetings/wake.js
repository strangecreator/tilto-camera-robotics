// A suspended mobile camera can keep encoding the same black frame once a
// second. A fast encoder or source also rules out a throttled preview callback.
export function cameraFlow(before, after) {
  const seconds = (after.at - before.at) / 1000
  if (!(seconds > 0)) return 'unknown'

  let measured = false
  for (const key of ['rendered', 'captured', 'encoded']) {
    const change = after[key] - before[key]
    if (!Number.isFinite(change) || change < 0) continue
    if (change > 2 * seconds) return 'moving'
    measured = true
  }

  return measured ? 'stalled' : 'unknown'
}
