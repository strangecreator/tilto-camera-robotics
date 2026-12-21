import { writeFile } from 'node:fs/promises'

import rig from '../../controller/src/geometry.json' with { type: 'json' }

function center(tag) {
  const part = rig.objects.find(part => part.tag === tag)
  return part.lo.map((value, i) => (value + part.hi[i]) / 2)
}

// A box can determine clearance only if one of its eight corners is extreme.
// Compare parts in the same rigid frame so this reduction holds at every angle.
function canTouchTable(part) {
  for (let signs = 0; signs < 8; signs++) {
    const covered = rig.objects.some(other => other.a === part.a && part.lo.every((low, axis) =>
      signs & (1 << axis) ? other.hi[axis] > part.hi[axis] : other.lo[axis] < low
    ))
    if (!covered) return true
  }
  return false
}

export function armGeometry() {
  const bounds = rig.objects
    .filter(part => part.a >= 2 && canTouchTable(part))
    .map(({ a, lo, hi }) => [a, ...lo, ...hi])

  return {
    joints: rig.hs,
    lens: rig.lens,
    bridge: center('R21E'),
    phone: center('150 × 74 mock phone'),
    reserve: rig.reserve,
    bounds
  }
}

if (import.meta.main) {
  const file = new URL('../renderer/arm-geometry.json', import.meta.url)
  const json = JSON.stringify(armGeometry(), null, 2).replace(/\[[\d.,\se+-]+\]/g, row => row.replace(/\s+/g, '').replaceAll(',', ', '))

  await writeFile(file, json + '\n')
}
