const opposite = {
  KeyW: 'KeyS', KeyS: 'KeyW',
  KeyA: 'KeyD', KeyD: 'KeyA',
  ArrowLeft: 'ArrowRight', ArrowRight: 'ArrowLeft',
  TiltUp: 'TiltDown', TiltDown: 'TiltUp'
}

// Turning the phone around its up axis reverses forward and right. Lift and pan keep their axes.
export function phoneInput(keys, dx, dy, flipped) {
  if (!flipped) return { keys: [...keys], dx, dy }

  const lift = keys.has('ShiftLeft') || keys.has('ShiftRight')
  const mapped = Array.from(keys, key => {
    if (lift && (key === 'KeyW' || key === 'KeyS')) return key
    return opposite[key] ?? key
  })

  return { keys: mapped, dx, dy: dy ? -dy : 0 }
}
