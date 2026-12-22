const opposite = {
  KeyW: 'KeyS', KeyS: 'KeyW',
  KeyA: 'KeyD', KeyD: 'KeyA',
  ArrowLeft: 'ArrowRight', ArrowRight: 'ArrowLeft',
  TiltUp: 'TiltDown', TiltDown: 'TiltUp'
}

// A half turn around phone up reverses pitch and roll. Pan stays relative to the starting heading.
export function cameraReadings(state, flipped) {
  if (!state || !flipped) return state
  return { ...state, tilt: -state.tilt, roll: -state.roll }
}

export function phoneInput(keys, dx, dy, flipped) {
  if (!flipped) return { keys: [...keys], dx, dy }

  const lift = keys.has('ShiftLeft') || keys.has('ShiftRight')
  const mapped = Array.from(keys, key => {
    if (lift && (key === 'KeyW' || key === 'KeyS')) return key
    return opposite[key] ?? key
  })

  // The Board already distinguishes Look from dragging. Both use the same mounted camera axes.
  return { keys: mapped, dx, dy: dy ? -dy : 0 }
}
