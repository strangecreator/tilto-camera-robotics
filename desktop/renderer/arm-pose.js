import rig from './arm-geometry.json' with { type: 'json' }

// Variant E joint angles are degrees from the L pose. The table is Z = 0 mm.
export const home = Object.freeze([0, -21, -39, 60, 0, 0])
export const gapWarning = rig.reserve + 10

function unit([x, y, z]) {
  const length = Math.hypot(x, y, z)
  return [x / length, y / length, z / length]
}

function transform(m, [x, y, z], w = 1) {
  return [
    x * m[0] + y * m[4] + z * m[8] + w * m[12],
    x * m[1] + y * m[5] + z * m[9] + w * m[13],
    x * m[2] + y * m[6] + z * m[10] + w * m[14]
  ]
}

// Rotate the parent's basis about the local joint axis and keep its pivot fixed.
// Matrices are column-major, ready for the renderer to apply to the static L geometry.
function turn(parent, anchor, pivot, [x, y, z], degrees) {
  const radians = degrees * (Math.PI / 180)
  const s = Math.sin(radians)
  const c = Math.cos(radians)
  const t = 1 - c
  const m = [
    ...transform(parent, [t * x * x + c, t * x * y + s * z, t * x * z - s * y], 0), 0,
    ...transform(parent, [t * x * y - s * z, t * y * y + c, t * y * z + s * x], 0), 0,
    ...transform(parent, [t * x * z + s * y, t * y * z - s * x, t * z * z + c], 0), 0,
    0, 0, 0, 1
  ]

  const rotated = transform(m, anchor)
  for (let i = 0; i < 3; i++) m[12 + i] = pivot[i] - rotated[i]
  return m
}

function tableGap(mats) {
  let gap = Infinity

  for (const [joint, x0, y0, z0, x1, y1, z1] of rig.bounds) {
    const m = mats[joint]
    const z = m[14] + m[2] * (m[2] < 0 ? x1 : x0) + m[6] * (m[6] < 0 ? y1 : y0) + m[10] * (m[10] < 0 ? z1 : z0)
    gap = Math.min(gap, z)
  }

  return gap
}

export function armPose(q = home, flippedPhone = false) {
  if (!Array.isArray(q) || q.length !== 6 || !rig.joints.every((_, i) => Number.isFinite(q[i]))) {
    throw new RangeError('Expected six finite joint angles')
  }

  const mats = [[1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]]
  const pivots = []
  const axes = []

  for (const [i, [anchor, direction]] of rig.joints.entries()) {
    const parent = mats[i]
    const axis = unit(direction)
    const pivot = transform(parent, anchor)

    pivots.push(pivot)
    axes.push(unit(transform(parent, axis, 0)))
    mats.push(turn(parent, anchor, pivot, axis, q[i]))
  }

  const head = mats[6]
  const phone = transform(head, rig.phone)
  const up = rig.lens.slice(4, 7)
  const lens = rig.lens.slice(12, 15)
  const referenceLens = transform(head, lens)

  // The phone turns inside the clamp. Keep the Board's joint frames and height reference fixed.
  const phoneMatrix = flippedPhone ? turn(head, rig.phone, phone, unit(up), 180) : head
  return {
    mats, pivots, axes, phone, phoneMatrix,
    height: referenceLens[2],
    lens: flippedPhone ? transform(phoneMatrix, lens) : referenceLens,
    bridge: transform(head, rig.bridge),
    right: unit(transform(phoneMatrix, rig.lens.slice(0, 3), 0)).map(n => -n),
    up: unit(transform(head, up, 0)),
    forward: unit(transform(phoneMatrix, rig.lens.slice(8, 11), 0)),
    gap: tableGap(mats)
  }
}
