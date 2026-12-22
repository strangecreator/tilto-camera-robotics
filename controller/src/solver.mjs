// Variant E kinematics, clearance and camera path planning from Meeting Camera 1.6-E.
// Each session owns its bounds and motion memory. Encoder references remain on the device.
import * as T from 'three'

import geometry from './geometry.json' with { type: 'json' }

export const home = Object.freeze([0, -21, -39, 60, 0, 0])

export function createSolver(DIMS, flippedPhone = false) {
  // Coordinates are in millimetres. Angles are offsets from the supported L pose.

  const V = (...a) => new T.Vector3(...a),
    M = () => new T.Matrix4(),
    rad = Math.PI / 180

  const clamp = (x, a, b) => Math.max(a, Math.min(x, b))
  const xyz = (m) => V().setFromMatrixPosition(m)

  const col = (m, i) => V().setFromMatrixColumn(m, i).normalize()

  const mix = (x, y, t) => x + (y - x) * t
  const smooth = (x) => {
    x = clamp(x, 0, 1)
    return x * x * (3 - 2 * x)
  }
  const zero = (n) => Array(n).fill(0)
  const names = ['Base', 'Shoulder', 'Elbow', 'Wrist bend', 'Roll', 'Head pan']

  const jointLimits = (_, i) => (i === 3 ? [DIMS[3][0], Math.min(90, DIMS[3][1])] : DIMS[i])

  // Receiver already maps the input directions. Move only the optical center
  // through the same half turn about the phone's up axis as the 3D view.
  const lensFrame = M().fromArray(geometry.lens)
  let flippedCenter
  if (flippedPhone) {
    const phone = geometry.objects.find((part) => part.tag === '150 × 74 mock phone')
    const center = V(...phone.lo).lerp(V(...phone.hi), 0.5)
    flippedCenter = xyz(lensFrame).sub(center).applyAxisAngle(col(lensFrame, 1), Math.PI).add(center)
  }

  function fk(m, q) {
    const rig = geometry,
      mats = [M()],
      pivots = [],
      axes = []
    for (let i = 0; i < rig.hs.length; i++) {
      let [o, v] = rig.hs[i],
        a = V(...v).normalize(),
        p = V(...o)
      pivots.push(p.clone().applyMatrix4(mats[i]))
      axes.push(a.clone().transformDirection(mats[i]))
      const r = M().makeRotationAxis(a, q[i] * rad)
      r.setPosition(p.clone().sub(p.clone().applyMatrix4(r)))
      mats.push(mats[i].clone().multiply(r))
    }
    const lens = mats.at(-1).clone().multiply(lensFrame)
    const reference = xyz(lens)
    const p = flippedCenter ? flippedCenter.clone().applyMatrix4(mats.at(-1)) : reference
    return { mats, pivots, axes, lens, p, reference, right: col(lens, 0).negate(), up: col(lens, 1), f: col(lens, 2) }
  }
  // J5 against the head, sampled every 2 degrees of roll at 3-degree J6 intervals.
  // Sentinel values ±92 mean no intersection found out to the ±90 simulation cap.

  function rollBoundsE(yaw) {
    if (!Number.isFinite(yaw)) throw new RangeError('Invalid E pan angle')
    const bin = Math.round(yaw / 3) + 60
    let lo = -90,
      hi = 90
    for (let delta = -2; delta <= 2; delta++) {
      // The ±180° end samples coincide, so only 120 of the 121 bins are distinct.
      const index = (((bin + delta) % 120) + 120) % 120
      const [a, b] = geometry.ePanGrid.rollGrid[index]
      lo = Math.max(lo, a === -92 ? -90 : a + 4)
      hi = Math.min(hi, b === 92 ? 90 : b - 4)
      if (Math.abs(delta) <= 1) {
        const [c, d] = geometry.ePanGrid.wirelessRoll[index]
        lo = Math.max(lo, c)
        hi = Math.min(hi, d)
      }
    }
    return [lo, hi]
  }

  const multiTurnE = (m) => m === 'E' && DIMS[5][1] - DIMS[5][0] > 360

  const headPhase = (m, yaw) => (multiTurnE(m) ? yaw - 360 * Math.floor((yaw + 180) / 360) : yaw)

  function rollBounds(m, yaw) {
    let [a, b] = rollBoundsE(yaw)
    if (multiTurnE(m)) {
      const rounded = (-Math.round((-yaw * 4096) / 360) * 360) / 4096
      if (Math.round(rounded / 3) !== Math.round(yaw / 3)) {
        const [c, d] = rollBoundsE(rounded)
        a = Math.max(a, c)
        b = Math.min(b, d)
      }
    }
    return [(Math.ceil((a * 4096) / 360) * 360) / 4096, (Math.floor((b * 4096) / 360) * 360) / 4096]
  }
  const clearanceParts = {
    E: geometry.objects
      .filter((o) => ['Phone', 'PCB', 'Clamp', 'R23', 'J6', 'R21', 'R22', 'R24'].includes(o.g) || o.a >= 5)
      .map((o) => ({ joint: o.a, box: new T.Box3(V(...o.lo), V(...o.hi)) }))
  }
  const pivotBoxes = {
    E: [5, 6].map((j) => clearanceParts.E.filter((o) => o.joint === j).reduce((box, o) => box.union(o.box), new T.Box3()))
  }
  // The shaft line misses the outer prongs of Link 5. Bound each stock
  // body in its own frame and screen the installed head and clamp.
  // Separation along 3 + 3 face normals and the 9 cross products of edges.
  // Return a signed margin so contactFaces can follow the constraint.

  function rigidEnvelope(parts) {
    const box = new T.Box3()
    for (const p of parts) box.union(new T.Box3(V(...p.lo), V(...p.hi)))
    const h = box.getSize(V()).multiplyScalar(0.5)
    return { c: box.getCenter(V()), h, r: h.length() }
  }

  function headEnvelopes(m, groups) {
    const parts = geometry.objects
    return groups.map((keys) => {
      const members = parts.filter((o) => o.a === 6 && keys.includes(o.g))
      const envelope = rigidEnvelope(members)
      return envelope
    })
  }
  const payloadBoxes = { E: headEnvelopes('E', [['Phone'], ['Clamp', 'Top', 'Bottom']]) }
  const stockBoxes = geometry.objects
    .filter((o) => o.a <= 3)
    .map((o) => ({
      ...rigidEnvelope([o]),
      joint: o.a,
      tag: o.tag
    }))
  const cartesian = [V(1, 0, 0), V(0, 1, 0), V(0, 0, 1)]

  function boxSeparation(stock, head, centre, axes) {
    const delta = centre.clone().sub(stock.c)
    const coarse = delta.length() - stock.r - head.r
    if (coarse > 3) return coarse
    const a = stock.h,
      b = head.h
    function gap(n) {
      return (
        Math.abs(delta.dot(n)) -
        a.x * Math.abs(n.x) -
        a.y * Math.abs(n.y) -
        a.z * Math.abs(n.z) -
        b.x * Math.abs(n.dot(axes[0])) -
        b.y * Math.abs(n.dot(axes[1])) -
        b.z * Math.abs(n.dot(axes[2]))
      )
    }
    let best = -Infinity
    for (let i = 0; i < 3; i++) best = Math.max(best, gap(cartesian[i]), gap(axes[i]))
    if (best > 3) return best
    const n = V()
    for (const u of cartesian)
      for (const v of axes) {
        n.crossVectors(u, v)
        if (n.lengthSq() > 1e-14) best = Math.max(best, gap(n.normalize()))
      }
    return best
  }

  function payloadContact(m, s, inv, margins) {
    for (let joint = 0; joint < 4; joint++) {
      const local = M().multiplyMatrices(inv[joint], s.mats.at(-1))
      const axes = [0, 1, 2].map((i) => col(local, i))
      for (const box of payloadBoxes[m]) {
        const centre = box.c.clone().applyMatrix4(local)
        for (const stock of stockBoxes)
          if (stock.joint === joint) {
            let margin = boxSeparation(stock, box, centre, axes) - 1.5
            if (margin < 0.1 && box.pieces) {
              margin = Infinity
              for (const piece of box.pieces) {
                const pos = piece.c.clone().applyMatrix4(local)
                margin = Math.min(margin, boxSeparation(stock, piece, pos, axes) - 1.5)
                if (!margins && margin < 0) break
              }
            }
            if (margins) margins.push(margin)
            else if (margin < 0) return stock.tag + ' clearance'
          }
      }
    }
    return ''
  }

  function bounds(m, q, s = fk(m, q), margins = null, feedbackAxis = -1) {
    for (let i = 0; i < q.length; i++) {
      if (!Number.isFinite(q[i]) || (i !== feedbackAxis && (q[i] < DIMS[i][0] - 1e-6 || q[i] > DIMS[i][1] + 1e-6))) {
        if (!margins) return { why: names[i] + ' limit', gap: 0 }
      }
    }
    if (margins) margins.push(90 - q[3])
    else if (q[3] > 90 + 1e-7 && feedbackAxis !== 3) return { why: 'J4 cable clearance', gap: 0 }
    const [lo, hi] = rollBounds(m, q[5])
    if (!margins && (q[4] < lo - 1e-6 || q[4] > hi + 1e-6)) return { why: 'R21 clearance · reduce roll or reframe', gap: 0 }
    let gap = 1e6,
      off = 0
    for (const part of geometry.objects) {
      if (part.a < 2) continue
      let r = s.mats[part.a].elements,
        height = r[14]
      for (let i = 0; i < 3; i++) height += r[4 * i + 2] * (r[4 * i + 2] < 0 ? part.hi[i] : part.lo[i])
      if (height < gap) {
        gap = height
        off = part.g
      }
      if (margins) margins.push(height - geometry.reserve)
    }
    if (!margins && gap < geometry.reserve) return { gap, why: 'Table clearance · ' + off }
    const [base, sh, el, wr, tip] = s.pivots
    const link = new T.Line3(sh, el),
      near = V()
    for (const p of [wr, tip, s.reference]) {
      const linkGap = link.closestPointToPoint(p, true, near).distanceTo(p) - 46
      const baseGap = Math.max(p.z - 103, Math.hypot(p.x, p.y) - 66)
      if (margins) margins.push(linkGap, baseGap)
      else if (linkGap < 0 || baseGap < 0) return { gap, why: 'Arm clearance' }
    }
    const inv = s.mats.map((x) => x.clone().invert())
    const why = payloadContact(m, s, inv, margins)
    if (why) return { gap, why }
    const test = (box, r, a, b, count, width) => {
      for (let i = 0; i <= count; i++) {
        const d = box.distanceToPoint(near.lerpVectors(a, b, i / count).applyMatrix4(r)) - width
        if (margins) margins.push(d)
        else if (d < 0) return true
      }
      return false
    }
    if (!margins) {
      let clear = true
      for (let j = 5; j <= 6; j++) {
        const box = pivotBoxes[m][j - 5],
          r = inv[j]
        if (test(box, r, sh, el, 7, 20) || test(box, r, el, wr, 7, 16) || test(box, r, sh, base, 4, 39)) {
          clear = false
          break
        }
      }
      if (clear) return { gap, why: '' }
    }
    for (const { box, joint } of clearanceParts[m]) {
      const r = inv[joint]
      if (test(box, r, sh, el, 7, 20)) return { gap, why: 'Upper arm clearance' }
      if (test(box, r, el, wr, 7, 16)) return { gap, why: 'Forearm clearance' }
      if (test(box, r, sh, base, 4, 39)) return { gap, why: 'Base clearance' }
    }
    return { gap, why: '' }
  }

  function linear(A, b) {
    const n = b.length
    for (let i = 0; i < n; i++) {
      let p = i
      for (let j = i + 1; j < n; j++) if (Math.abs(A[j][i]) > Math.abs(A[p][i])) p = j
      ;[A[i], A[p]] = [A[p], A[i]]
      ;[b[i], b[p]] = [b[p], b[i]]
      for (let j = i + 1; j < n; j++) {
        const c = A[j][i] / A[i][i]
        for (let k = i; k < n; k++) A[j][k] -= c * A[i][k]
        b[j] -= c * b[i]
      }
    }
    for (let i = n - 1; i >= 0; i--) {
      for (let j = i + 1; j < n; j++) b[i] -= A[i][j] * b[j]
      b[i] /= A[i][i]
    }
    return b
  }

  const inner = (x, y) => x.reduce((v, a, i) => v + a * y[i], 0)
  const maxAbs = (v) => Math.max(...v.map(Math.abs))

  function constrainedStep(H, g, faces) {
    const n = g.length,
      active = []
    let point = zero(n)
    for (let iter = 0; iter < 34; iter++) {
      const A = H.map((row, i) => row.concat(active.map((r) => r.a[i])))
      for (const f of active) A.push(f.a.concat(zero(active.length)))
      const x = linear(A, g.concat(active.map((r) => r.b)))
      if (!x.every(Number.isFinite)) return point
      let hit,
        alpha = 1
      for (const face of faces) {
        if (active.includes(face)) continue
        const end = inner(face.a, x)
        if (end <= face.b + 1e-8) continue
        const start = inner(face.a, point)
        const t = Math.max(0, (face.b - start) / (end - start))
        if (t < alpha) {
          alpha = t
          hit = face
        }
      }
      point = point.map((v, i) => mix(v, x[i], alpha))
      if (hit) {
        if (active.length >= n) return point
        active.push(hit)
      } else {
        let k = -1
        for (let j = 0; j < active.length; j++) if (x[n + j] < (k < 0 ? -1e-7 : x[n + k])) k = j
        if (k < 0) return point
        active.splice(k, 1)
      }
    }
    return point
  }

  function coordinateFace(n, i, sign, room) {
    const a = zero(n)
    a[i] = sign
    return { a, b: Math.max(0, room) }
  }

  function speedFaces(m, q, limit) {
    const faces = []
    for (let i = 0; i < q.length; i++) {
      const [lo, hi] = jointLimits(m, i)
      faces.push(coordinateFace(q.length, i, 1, Math.min(limit, hi - q[i])))
      faces.push(coordinateFace(q.length, i, -1, Math.min(limit, q[i] - lo)))
    }
    return faces
  }
  // The reachable roll corridor changes discontinuously at half-bin crossings.
  // Check the whole line on each side of those boundaries, even in a short step.

  function sweepCheck(m, q, end, returning = false) {
    const dq = q.map((v, i) => end[i] - v)
    const n = Math.max(1, Math.ceil(maxAbs(dq) / 0.43))
    const cuts = Array.from({ length: n }, (_, i) => (i + 1) / n)
    if (dq[5]) {
      const a = Math.min(q[5], end[5]),
        b = Math.max(q[5], end[5])
      for (let edge = Math.ceil((a - 1.5) / 3) * 3 + 1.5; edge <= b; edge += 3) {
        const t = (edge - q[5]) / dq[5]
        // A rounded pan target can enter the tighter bin before roll has
        // cleared it. Reserve one encoder count on both axes when homing.
        if (returning && dq[4]) {
          const count = 360 / 4096
          const progress = Math.max(0, t - count / Math.abs(dq[5]))
          const roll = q[4] + Math.sign(dq[4]) * Math.max(0, Math.abs(dq[4]) * progress - count)
          const [lo, hi] = rollBounds(m, edge + Math.sign(dq[5]) * 1e-6)
          if (roll < lo || roll > hi) return { why: 'R21 clearance · reduce roll or reframe' }
        }
        for (const dt of [-1e-7, 1e-7]) if (t + dt > 0 && t + dt < 1) cuts.push(t + dt)
      }
      cuts.sort((x, y) => x - y)
    }
    let safe = 0
    for (const t of cuts) {
      const sample = t === 1 ? end : q.map((v, i) => v + t * dq[i])
      const check = bounds(m, sample)
      if (check.why) return { why: check.why, sample, t, safe }
      safe = t
    }
    return { safe: 1 }
  }

  function separation(m, q) {
    const margins = []
    bounds(m, q, fk(m, q), margins)
    return margins
  }
  // Linearize only the most restrictive violated distances. Check the nonlinear path again after solving.

  function contactFaces(m, q, hit) {
    const d = separation(m, hit.sample)
    const worst = d
      .map((x, i) => [x, i])
      .filter(([x]) => x < 0)
      .sort((a, b) => a[0] - b[0])
      .slice(0, 5)
    if (!worst.length) return []
    const columns = q.map((_, j) =>
      separation(
        m,
        hit.sample.map((v, i) => v + (i === j ? 0.002 : 0))
      )
    )
    return worst
      .map(([x, i]) => {
        const a = columns.map((c) => (x - c[i]) / 0.002)
        const b =
          x +
          inner(
            a,
            q.map((v, i) => hit.sample[i] - v)
          )
        return { a, b: Math.max(0, (b - 0.002) / hit.t) }
      })
      .filter((face) => maxAbs(face.a) > 1e-7)
  }

  function wristFaces(m, q, hit) {
    const [lo, hi] = rollBounds(m, hit.sample[5])
    const dir = hit.sample[5] > q[5] ? 1 : -1
    const side = hit.sample[4] > hi ? 1 : -1
    const d = side > 0 ? hi - q[4] : q[4] - lo
    const wall = 3 * Math.round(q[5] / 3) + dir * 1.5
    const guard = multiTurnE(m) ? 180 / 4096 : 0
    const hold = coordinateFace(6, 5, dir, dir * (wall - q[5]) - guard - 0.00001)
    if (d >= 0) return [[coordinateFace(6, 4, side, d)], [hold]]
    return [[hold]]
  }

  function lensColumns(s) {
    return s.axes.map((u, i) => {
      const v = u.clone().cross(s.p.clone().sub(s.pivots[i])).multiplyScalar(rad)
      return [...v, u.dot(s.right), -u.dot(s.up), -u.dot(s.f)]
    })
  }

  function taskMatrix(columns, b, weights, along, boost, damping) {
    const w2 = weights.map((w) => w * w)
    const component = (v) => v[0] * along.x + v[1] * along.y + v[2] * along.z
    const dot = (u, v) => u.reduce((p, x, i) => p + x * v[i] * w2[i], 0) + boost * component(u) * component(v)
    const H = columns.map((u, i) => columns.map((v, j) => dot(u, v) + (i === j ? damping * damping : 0)))
    return { H, g: columns.map((u) => dot(u, b)) }
  }

  function costOf(problem, dq) {
    return 0.5 * problem.H.reduce((z, r, i) => z + dq[i] * inner(r, dq), 0) - inner(problem.g, dq)
  }

  function tryStep(m, q, problem, faces) {
    const todo = [faces]
    let best = { q, score: 0 },
      reason = ''
    for (let i = 0; i < 7 && todo.length; i++) {
      const limits = todo.shift(),
        dq = constrainedStep(problem.H, problem.g, limits)
      if (maxAbs(dq) < 1e-8 || costOf(problem, dq) >= best.score) continue
      const next = q.map((v, k) => clamp(v + dq[k], ...jointLimits(m, k)))
      const hit = sweepCheck(m, q, next)
      if (!hit.why) {
        best = { q: next, score: costOf(problem, dq) }
        continue
      }
      if (!reason) reason = hit.why
      if (hit.why.startsWith('R21')) {
        for (const extra of wristFaces(m, q, hit)) todo.push(limits.concat(extra))
      } else {
        const extra = contactFaces(m, q, hit)
        if (extra.length) todo.push(limits.concat(extra))
      }
      if (hit.safe) {
        const short = dq.map((x) => x * hit.safe)
        const score = costOf(problem, short)
        if (score < best.score) best = { score, q: q.map((v, k) => v + short[k]) }
      }
    }
    best.reason = reason
    return best
  }

  function motionDelta(s, next) {
    const turn = new T.Quaternion()
      .setFromRotationMatrix(next.lens)
      .multiply(new T.Quaternion().setFromRotationMatrix(s.lens).invert())
    const omega = V(turn.x, turn.y, turn.z).multiplyScalar((Math.sign(turn.w) * 2) / rad)
    return [...next.p.clone().sub(s.p), omega.dot(s.right), -omega.dot(s.up), -omega.dot(s.f)]
  }
  // The optical axis and room vertical define a horizon. Keep roll in this
  // frame, including a deliberate tilt of the screen set with the arrow keys.
  const horizon = (s) => Math.atan2(s.right.z, s.up.z) / rad

  const angleDiff = (a, b) => ((a - b + 540) % 360) - 180

  function lookFrame(s) {
    const right = V(s.f.y, -s.f.x, 0)
    const scale = Math.max(1e-8, right.length())
    right.divideScalar(scale)
    return {
      right,
      up: right.clone().cross(s.f),
      scale,
      yaw: Math.atan2(s.f.x, s.f.y) / rad,
      pitch: Math.atan2(s.f.z, scale) / rad,
      roll: horizon(s)
    }
  }

  function lookColumns(s, frame) {
    return lensColumns(s).map((c, i) => {
      const u = s.axes[i],
        pan = -u.dot(frame.up)
      c[3] = u.dot(frame.right)
      c[4] = pan
      c[5] -= (pan * s.f.z) / frame.scale
      return c
    })
  }

  function lookDelta(s, next, frame) {
    const f = lookFrame(next)
    return [
      ...next.p.clone().sub(s.p),
      f.pitch - frame.pitch,
      angleDiff(f.yaw, frame.yaw) * frame.scale,
      angleDiff(f.roll, frame.roll)
    ]
  }
  // One-dimensional projection on the true nonlinear horizon constraint.
  // Take up residuals only on joints with travel and recheck the complete step.

  function keepHorizon(m, q, p, goal, limit) {
    for (const fraction of [1, 0.8, 0.5, 0.25, 0.1]) {
      const x = q.map((a, i) => mix(a, p[i], fraction))
      for (let j = 0; j < 5; j++) {
        const s = fk(m, x),
          frame = lookFrame(s)
        const error = angleDiff(goal, frame.roll)
        if (Math.abs(error) < 1e-8) {
          if (!sweepCheck(m, q, x).why) return x
          break
        }
        if (Math.abs(error) > 5 || frame.scale < 1e-6) break
        const slope = lookColumns(s, frame).map((c) => c[5])
        let k = -1,
          step = 0,
          score = 0
        for (let i = 0; i < x.length; i++) {
          const d = slope[i]
          if (Math.abs(d) < 1e-6) continue
          const [lo, hi] = i === 4 ? rollBounds(m, x[5]) : jointLimits(m, i)
          const inc = clamp(error / d, Math.max(lo, q[i] - limit) - x[i], Math.min(hi, q[i] + limit) - x[i])
          const value = Math.abs(d) * Math.min(1, (inc * d) / error)
          if (value > score) {
            k = i
            step = inc
            score = value
          }
        }
        if (k < 0) break
        x[k] += step
      }
    }
    return null
  }

  function componentRow(cols, v, start = 0) {
    return cols.map((c) => c[start] * v.x + c[start + 1] * v.y + c[start + 2] * v.z)
  }

  function tube(faces, cols, along, side, maxSide, slope = 1.08) {
    // Let the lens follow a slanted or curved path, but never wander sideways indefinitely.
    const a = componentRow(cols, along)
    const u = Math.abs(along.z) < 0.7 ? V(0, 0, 1) : V(1, 0, 0)
    u.cross(along).normalize()
    for (const axis of [u, u.clone().cross(along)]) {
      const row = componentRow(cols, axis)
      for (const sign of [-1, 1]) faces.push({ a: row.map((v, i) => sign * v - slope * a[i]), b: 0 })
    }
    if (side.length() > maxSide - 10) {
      faces.push({ a: componentRow(cols, side.clone().normalize()), b: Math.max(0, maxSide - side.length()) })
    }
  }
  // When the links line up, J2 and J4 can nearly cancel a large change
  // in J3. Velocity history alone carries the bend through straight, then
  // the next solve tries to undo it. Penalize J3 speed itself in that zone.
  // The soft cost still allows a necessary crossing at a wrist stop.
  const extensionZone = 10

  function dampExtension(s, model, along, positionWeight = 1) {
    const bend = Math.abs(bendAngle(s))
    // Fade out over 10 degrees. At straight, price one degree of bend
    // like 4 mm of position error in the unit-weight least squares task.
    if (bend >= extensionZone) return
    // Reduce the penalty on inward commands. At the radial threshold
    // used by crossExtension the elbow is free to fold at full speed.
    const radial = s.pivots[3].clone().sub(s.pivots[1]).normalize()
    const strength = along ? smooth((radial.dot(along) + 0.52) / 0.22) : 1
    model.H[2][2] += ((4 * positionWeight) ** 2 * strength * smooth(1 - bend / extensionZone)) / (1 + (bend / 2) ** 2)
  }
  // Five variables remain after fixing the horizon. On this mount, spend J6 travel
  // together with base yaw to hold the view. Near a stop, compare paths
  // that leave pan free or recover pan travel by counter-rotating the base.

  function pivotCandidate(m, q, s, ref, along, side, mm, dt, policy, prev) {
    const level = lookFrame(s),
      cols = lookColumns(s, level),
      limit = 90 * dt
    const strict = policy === 'hold',
      limits = speedFaces(m, q, limit)
    // Let a fast joint brake through a slower step before changing direction.
    if (prev)
      for (let j = 0; j < prev.length; j++) {
        if (Math.abs(prev[j]) > 50) limits.push(coordinateFace(q.length, j, -Math.sign(prev[j]), 20 * dt))
      }
    const sight = s.f.angleTo(ref.f) / rad,
      cap = 34
    const guard = policy === 'edge' ? 16 : strict ? 14 : 12
    tube(limits, cols, along, side, guard, policy === 'edge' ? 2.4 : strict ? 1.08 : 0.67)
    limits.push({ a: componentRow(cols, along), b: mm })
    if (!strict) {
      for (let i = 0; i < 8; i++) {
        const a = (i * Math.PI) / 4
        limits.push({ a: cols.map((c) => c[3] * Math.cos(a) + c[4] * Math.sin(a)), b: 22.6 * dt })
      }
      if (sight > cap - 18) {
        const vx = ref.f
          .clone()
          .negate()
          .divideScalar(Math.sin(sight * rad))
        limits.push({
          a: s.axes.map((axis) => axis.clone().cross(s.f).dot(vx)),
          b: Math.max(0, cap - 0.05 - sight) * Math.min(1, 2.5 * dt)
        })
      }
    }
    const restore = lookDelta(s, ref, level)
    const dp = along
      .clone()
      .multiplyScalar(mm)
      .add(
        side
          .clone()
          .multiplyScalar(-dt * 6)
          .clampLength(0, mm * 0.45)
      )
    const turn = V(restore[3], restore[4], 0)
      .multiplyScalar(dt * (strict ? 16 : 2.5))
      .clampLength(0, 0.35 * mm)
    const weight = strict ? 95 : policy === 'edge' ? 1.5 : 3 + 5 * Math.max(0, sight / 17 - 1) ** 2
    const target = [...dp, ...turn]
    // Within a step of full bank, J5 may have no room left for the
    // nonlinear correction. Enforce zero optical roll in the linear solve too.
    if (90 - Math.abs(q[4]) <= limit) {
      for (const sign of [-1, 1]) limits.push({ a: cols.map((c) => sign * c[5]), b: 0 })
    }
    const boost = strict ? 4 : policy === 'edge' ? 38 : 25
    const model = taskMatrix(cols, target, [1, 1, 1, weight, weight, 600], along, boost, strict ? 0.08 : 0.23)
    if (policy === 'centre' || policy === 'swing') {
      const goal = policy === 'centre' ? 0 : -Math.sign(headPhase(m, ref.j6)) * 45
      const error = multiTurnE(m) ? headPhase(m, goal - ref.j6) + (ref.j6 - q[5]) : goal - q[5]
      model.H[5][5] += 6
      model.g[5] += 6 * clamp(error * dt * 5, -88 * dt, 88 * dt)
    }
    if (prev)
      for (let j = 0; j < q.length; j++) {
        const damping = strict ? 1.1 : 1.75
        model.H[j][j] += damping
        model.g[j] += damping * prev[j] * dt
      }
    dampExtension(s, model, along)
    const r = tryStep(m, q, model, limits)
    // The roll correction can consume more travel than the linear model
    // predicts near a wrist stop. Retry a smaller motion on the same ray.
    const blocked = () => ({
      q,
      why:
        sight > cap - 0.5
          ? 'View limit'
          : side.length() > 17.5
            ? 'Path deviation limit'
            : r.reason || nearestLimits(m, q) || 'Reach limit'
    })
    if (r.q === q) return blocked()
    for (const fraction of [1, 0.6, 0.3]) {
      const next = fraction === 1 ? r.q : q.map((v, j) => mix(v, r.q[j], fraction))
      const p = keepHorizon(m, q, next, ref.heldRoll ?? horizon(ref), limit)
      if (!p) continue
      const now = fk(m, p),
        d = now.p.clone().sub(s.p),
        distance = d.dot(along)
      const gain = distance / mm,
        lateral = d.addScaledVector(along, -distance)
      const miss = lateral.clone().add(side).length()
      const yaw = now.f.angleTo(s.f) / rad,
        bearing = now.f.angleTo(ref.f) / rad
      if (gain < 0.025 || yaw > 26 * dt || bearing > cap || miss > 18 || lateral.length() > 1.35 * mm) continue
      return {
        q: p,
        gain,
        miss,
        bearing,
        assisted: !strict || gain < 0.96 || lateral.length() > 0.07 * mm,
        reason: strict ? (lateral.length() > 0.07 * mm ? 'Following a curve' : '') : 'Turning to continue'
      }
    }
    return blocked()
  }
  let straightOnly = false
  // E translation follows the line established at key-down. The showroom
  // solver can swivel the phone or cross the elbow to gain extra reach.
  // Those are useful framing moves only when the operator also asks to turn.

  function linePose(m, q, ref, along, distance, lockPan, limit) {
    const target = ref.p.clone().addScaledVector(along, distance)
    // A centred head can translate along the arm plane with J6 parked.
    // Solve position, pitch and bank in that case. Small nonparallel CAD
    // offsets then appear as a fraction of a degree of yaw. For a turned
    // head, solve all six components to counteract base rotation.
    const rows = lockPan ? [0, 1, 2, 3, 5] : [0, 1, 2, 3, 4, 5]
    let p = q
    const start = fk(m, q),
      bend = bendAngle(start)
    // Encoder rounding can land just across the inverse's singular point.
    // Seed the inward solve on the folded branch. This trial stays inside
    // the solver and only a fully checked on-line solution can be sent.
    if (Math.abs(bend) < 1 && start.pivots[3].clone().sub(start.pivots[1]).dot(along) < 0) {
      const fold = (bend < 0 ? -1 : 1) * Math.min(limit, 1)
      p = q.slice()
      p[1] -= fold / 2
      p[2] += fold
      p[3] -= fold / 2
    }
    for (let i = 0; i < 12; i++) {
      const here = fk(m, p),
        cols = lensColumns(here)
      const err = motionDelta(here, ref)
      err.splice(0, 3, ...target.clone().sub(here.p))
      const delta = linear(
        rows.map((r) => cols.slice(0, rows.length).map((c) => c[r])),
        rows.map((r) => err[r])
      )
      const size = maxAbs(delta)
      if (!Number.isFinite(size)) return null
      if (size < 1e-7) return p
      // At full extension the inverse can be very large even on the first
      // inward step. Stay in the local branch while refining the solution.
      const scale = Math.min(1, limit / size)
      p = p.map((v, j) => v + scale * (delta[j] ?? 0))
      if (maxAbs(p.map((v, j) => v - q[j])) > limit * 2) return null
    }
    return null
  }

  function straightTravel(m, q, s, ref, along, mm, dt, memory, axial) {
    if (memory.stop?.pose === q) return { q, why: memory.stop.why, gain: 0 }
    const distance = s.p.clone().sub(ref.p).dot(along)
    const lockPan = axial && Math.abs(headPhase(m, ref.j6)) <= 0.5
    const limit = 90 * dt,
      bend = bendAngle(s)
    let why = 'End of straight travel',
      step = mm,
      lo = 0,
      hi = mm,
      best
    // Shorten the step along the same ray when a joint cannot keep up.
    // Never bank the untravelled distance or fall back to a turn.
    const attempt = (step) => {
      const p = linePose(m, q, ref, along, distance + step, lockPan, limit)
      if (!p || p === q || maxAbs(p.map((v, j) => v - q[j])) > limit + 1e-7) return
      const end = fk(m, p),
        next = bendAngle(end)
      if (bend * next < 0) return
      // Brake over the final part of extension. The reverse key can fold
      // the elbow immediately, even after W has been held against the end.
      if (Math.abs(bend) - Math.abs(next) > Math.abs(bend) * (1 - Math.exp(-12 * dt))) return
      const check = sweepCheck(m, q, p)
      if (check.why) {
        why = check.why
        return
      }
      return p
    }
    // Refine after finding a feasible step. Simply taking the first half
    // step creates a sawtooth in the elbow velocity just before extension.
    for (let i = 0; i < 23 && step > 1e-8; i++) {
      const p = attempt(step)
      if (p) {
        best = p
        lo = step
      } else hi = step
      if (hi - lo <= Math.max(1e-7, lo / 100)) break
      step = (hi + lo) / 2
    }
    if (best) {
      memory.prev = best.map((v, j) => (v - q[j]) / dt)
      return { q: best, gain: lo / mm }
    }
    memory.prev = null
    memory.stop = { pose: q, why }
    return { q, why, gain: 0 }
  }

  function pivotStrategy(m, q, ref, along, speed) {
    // Estimate progress in mm relative to the original input ray over 1.1 s.
    // Penalize each degree of lost aim and each mm of lateral excursion.
    const dt = 1 / 20,
      origin = fk(m, q).p
    function score(policy) {
      let p = q,
        advance = 0,
        turn = 0,
        miss = 0,
        prev = null
      for (let i = 0; i < 22; i++) {
        const s = fk(m, p),
          side = s.p.clone().sub(ref.p)
        side.addScaledVector(along, -side.dot(along))
        const step = pivotCandidate(m, p, s, ref, along, side, speed * dt, dt, policy, prev)
        if (step.why) break
        prev = step.q.map((v, j) => (v - p[j]) / dt)
        p = step.q
        advance = fk(m, p).p.sub(origin).dot(along)
        turn = Math.max(turn, step.bearing)
        miss = Math.max(miss, step.miss)
      }
      return advance - 1.25 * turn - 0.24 * miss
    }
    const options = Math.abs(headPhase(m, q[5])) > 30 ? ['free', 'centre', 'swing'] : ['free', 'centre']
    let best = 'free',
      high = score(best)
    for (const name of options.slice(1)) {
      const value = score(name)
      if (value > high + 0.65) {
        high = value
        best = name
      }
    }
    return best
  }

  function pivotTravel(m, q, s, ref, along, side, mm, dt, memory, canRoute) {
    const stop = memory.stop
    if (stop && stop.pose.every((x, j) => x === q[j]) && Math.abs(stop.speed - mm / dt) < 1e-5)
      return { q, why: stop.why, gain: 0 }
    memory.stop = null
    const attempt = (policy) => pivotCandidate(m, q, s, ref, along, side, mm, dt, policy, memory.prev)
    const use = (r) => {
      memory.prev = r.q.map((v, i) => (v - q[i]) / dt)
      return r
    }
    let fixed
    if (!memory.policy) {
      fixed = attempt('hold')
      if (canRoute && !memory.crossed && (!memory.prev || fixed.why || fixed.gain < 0.16)) {
        memory.route = crossExtension(m, q, s, along, side)
        if (memory.route) {
          memory.crossed = true
          memory.prev = null
          const step = followRoute(m, q, memory, dt)
          if (step) return step
        }
      }
      if (!fixed.why && fixed.gain >= 0.16) return use(fixed)
      memory.policy = canRoute ? pivotStrategy(m, q, ref, along, mm / dt) : 'free'
      memory.unwind = memory.policy !== 'free'
    }
    let best = attempt(memory.policy)
    if (best.why || best.gain < 0.38) {
      for (const mode of ['free', 'edge']) {
        if (mode === memory.policy) continue
        const alt = attempt(mode)
        if (!alt.why && (best.why || alt.gain > best.gain + 0.08)) best = alt
      }
    }
    if (!best.why) return use(best)
    if (fixed && !fixed.why) return use(fixed)
    if (canRoute) {
      memory.route = lookAhead(m, q, s, along, null, ref, side, best.why, lookFrame(s))
      if (memory.route) {
        const step = followRoute(m, q, memory, dt)
        if (step) return step
      }
    }
    memory.stop = { pose: q.slice(), speed: mm / dt, why: best.why }
    return { q, why: best.why, gain: 0 }
  }

  function nearestLimits(m, q) {
    const near = []
    for (let i = 0; i < q.length; i++) {
      const [lo, hi] = i === 4 ? rollBounds(m, q[5]) : jointLimits(m, i)
      if (Math.min(q[i] - lo, hi - q[i]) < 1.6) near.push('J' + (i + 1))
    }
    return near.join(' + ')
  }

  function solveCamera(m, q, input, dt, memory, canRoute) {
    const result = planStep(m, q, input, dt, memory, canRoute)
    if (result.why || result.q === q || input.roll) return result
    // The coordinated travel solvers have already swept the projected step.
    if (!input.pan && !input.tilt && !result.routing) return result
    const corrected = keepHorizon(m, q, result.q, memory.start.heldRoll ?? horizon(memory.start), 90 * dt)
    if (!corrected) {
      memory.route = memory.prev = null
      return { q, why: result.reason || 'Horizon limit', gain: 0 }
    }
    memory.prev = corrected.map((v, i) => (v - q[i]) / dt)
    return { ...result, q: corrected }
  }

  function planStep(m, q, input, dt, memory, canRoute) {
    const s = fk(m, q)
    const { travel = 0, slide = 0, lift = 0, pan = 0, tilt = 0, roll = 0 } = input
    const dp = V().addScaledVector(s.f, travel).addScaledVector(s.right, slide).addScaledVector(s.up, lift)
    const mm = dp.length(),
      turn = Math.hypot(tilt, pan, roll)
    memory.translating = m === 'E' && mm > 1e-8 && !turn
    if (!(mm + turn > 1e-8)) {
      memory.start = memory.route = memory.prev = memory.pivot = memory.stop = null
      return { q }
    }
    const along = dp.clone().normalize()
    // Keep the pivot across reversals within one continuous mouse gesture.
    if (!mm && !roll) memory.pivot = (memory.mode === m && memory.start && memory.pivot) || s.p
    else memory.pivot = null
    const key = [travel, slide, lift, tilt, pan, roll].map(Math.sign).join('/')
    if (!memory.start || memory.key !== key || memory.mode !== m) {
      memory.start = s
      memory.key = key
      memory.mode = m
      memory.stop = null
      memory.policy = null
      memory.crossed = false
      memory.start.j6 = q[5]
      memory.along = along.clone()
      memory.unwind = null
      memory.route = null
      memory.rest = false
      memory.prev = null
    }
    if (memory.route) {
      const step = followRoute(m, q, memory, dt)
      if (step) return step
    }
    const ref = memory.start,
      side = V()
    const level = turn ? lookFrame(s) : null
    let rot = [tilt, pan, roll]
    if (level) {
      // Rotate screen input into yaw and elevation. Yaw is about room Z,
      // so a closed mouse path cannot accumulate a twist of the image.
      const a = level.roll * rad,
        c = Math.cos(a),
        t = Math.sin(a)
      // A little bank feeds a pitch error into every degree of screen pan.
      // For sustained horizontal panning rotate around room Z, maintaining
      // the initial elevation. Keep ordinary screen axes for combined inputs.
      const spin = multiTurnE(m) && !straightOnly && pan && !tilt && !roll && !mm
      const pitch = spin
        ? clamp((lookFrame(ref).pitch - level.pitch) * dt * 8, -Math.abs(pan), Math.abs(pan))
        : c * tilt + t * pan
      const yaw = spin ? pan : c * pan - t * tilt
      const cap = Math.max(89.5, Math.abs(level.pitch))
      rot = [clamp(pitch, -cap - level.pitch, cap - level.pitch), level.scale * yaw, roll]
    }
    if (turn && !mm) {
      dp.copy(memory.pivot || ref.p)
        .sub(s.p)
        .multiplyScalar(Math.min(0.5, dt * 16))
        .clampLength(0, turn * 4)
    }
    if (!turn) {
      along.copy(memory.along)
      side.copy(s.p).sub(ref.p)
      side.addScaledVector(along, -side.dot(along))
      if (m === 'E' && straightOnly) return straightTravel(m, q, s, ref, along, mm, dt, memory, !slide && !lift)
      return pivotTravel(m, q, s, ref, along, side, mm, dt, memory, canRoute)
    }
    const b = [...dp, ...rot],
      cols = lookColumns(s, level)
    const measure = (next) => lookDelta(s, next, level)
    const limit = 90 * dt,
      faces = speedFaces(m, q, limit)
    const weights = [1, 1, 1, 55, 55, !roll ? 600 : 34]
    const solveFor = (target) => {
      const problem = taskMatrix(cols, target, weights, along, mm ? 2 : 0, 0.025)
      if (memory.prev) {
        for (let j = 0; j < q.length; j++) {
          problem.H[j][j] += 1.8
          problem.g[j] += 1.8 * memory.prev[j] * dt
        }
      }
      dampExtension(s, problem)
      return tryStep(m, q, problem, faces)
    }
    let result = solveFor(b)
    let next = fk(m, result.q),
      moved = measure(next)
    const dq = result.q.map((v, i) => v - q[i])
    if (!result.reason && maxAbs(dq) > 0.025) {
      // One Newton correction removes most of the second-order pivot error at interactive rates.
      const corr = b.map((v, i) => v - moved[i] + dq.reduce((z, x, j) => z + x * cols[j][i], 0))
      const improved = solveFor(corr)
      if (!improved.reason && maxAbs(improved.q.map((v, i) => v - result.q[i])) < 0.25 * limit) {
        result = improved
        next = fk(m, result.q)
        moved = measure(next)
      }
    }
    const linearMotion = next.p.clone().sub(s.p)
    const magnitude = Math.hypot(...rot)
    const gain = inner(moved.slice(3), rot) / Math.max(1e-14, magnitude * magnitude)
    const wrong = Math.hypot(...moved.slice(3).map((v, i) => v - rot[i] * gain))
    const blocked = gain < 0.045 || wrong > magnitude * gain * 1.6 || (!mm && linearMotion.length() > turn * 20)
    const reason = result.reason || nearestLimits(m, result.q)
    if (blocked) {
      memory.prev = null
      // A blocked look direction must not eat a simultaneous keyboard command.
      if (mm) {
        for (const partial of [
          { travel, slide, lift },
          { pan, tilt, roll }
        ]) {
          const only = solveCamera(m, q, partial, dt, {}, false)
          if (only.why) continue
          // At contact, travel that undoes a simultaneous tilt can alternate
          // with that tilt forever. Prefer the feasible turn in this case.
          if (partial.travel || partial.slide || partial.lift) {
            const dr = measure(fk(m, only.q)).slice(3)
            if (inner(dr, rot) < -0.05 * magnitude * magnitude) continue
          }
          return { ...only, assisted: true, reason: reason || 'Partial input' }
        }
      }
      if (canRoute && !roll && !memory.rest && turn >= dt * 22 && !mm && magnitude > dt * 4) {
        const axis = V(...rot).normalize()
        memory.route = lookAhead(m, q, s, along, axis, ref, side, reason, level)
        memory.rest = true
        if (memory.route) {
          const step = followRoute(m, q, memory, dt)
          if (step) return step
        }
      }
      return { q, why: reason || 'Reach limit', gain: 0 }
    }
    memory.rest = false
    memory.prev = result.q.map((v, j) => (v - q[j]) / dt)
    const assisted = !!reason || gain < 0.96 || linearMotion.length() > mm + turn * 0.12
    return { q: result.q, reason, gain, assisted }
  }
  // If the local step stalls, test short two-segment paths. First bias a joint away
  // from a stop (or look both ways on the wrist map), then recover the requested frame.
  // Only a checked path with useful net progress can move the camera. Never queue input.

  function lookAhead(m, q, s, along, turnAxis, ref, side, reason, level) {
    const turning = !!turnAxis
    const probes = [[-1, 0]]
    for (let j = 0; j < q.length; j++) {
      const [lo, hi] = j === 4 ? rollBounds(m, q[5]) : jointLimits(m, j)
      if (q[j] - lo < 4) probes.push([j, 1])
      if (hi - q[j] < 4) probes.push([j, -1])
    }
    probes.push([5, -1], [5, 1])
    if (reason.includes('clearance') || probes.length === 1) probes.push([3, 1], [3, -1], [2, 1], [2, -1])
    let best = null,
      high = 0
    const stepTime = 0.08
    const origin = q
    for (const [bias, sign] of probes) {
      let prev = q,
        quality = 0
      const points = []
      for (let i = 1; i <= 2; i++) {
        const state = i === 1 ? s : fk(m, prev)
        const cols = level ? lookColumns(state, lookFrame(state)) : lensColumns(state)
        const actual = level ? lookDelta(s, state, level) : motionDelta(s, state)
        const target = turning
          ? [0, 0, 0, ...turnAxis.clone().multiplyScalar(3 * i)]
          : [...along.clone().multiplyScalar(6 * i), 0, 0, 0]
        const b = target.map((v, k) => v - actual[k])
        const weights = turning ? [1, 1, 1, 28, 28, level ? 600 : 24] : [1, 1, 1, 28, 28, 8]
        const model = taskMatrix(cols, b, weights, along, turning ? 0 : 3, 0.22)
        if (i === 1 && bias >= 0) {
          model.H[bias][bias] += 12
          model.g[bias] += 12 * sign * 5
        }
        const faces = speedFaces(m, prev, 90 * stepTime)
        const result = tryStep(m, prev, model, faces)
        if (level) {
          result.q = keepHorizon(m, prev, result.q, level.roll, 90 * stepTime)
          if (!result.q) break
        }
        const next = fk(m, result.q),
          d = level ? lookDelta(s, next, level) : motionDelta(s, next)
        const delta = V(...d.slice(0, 3)),
          rot = V(...d.slice(3))
        const advance = turning ? turnAxis.dot(rot) : along.dot(delta)
        const across = turning
          ? rot.clone().addScaledVector(turnAxis, -advance)
          : delta.clone().addScaledVector(along, -advance)
        if (advance < (i === 1 ? -0.12 : turning ? 0.85 : 1.75)) break
        if (turning) {
          if (across.length() > 1.1 || delta.length() > 28 * i) break
          quality = advance - 1.6 * across.length() - 0.048 * delta.length()
        } else {
          if (next.f.angleTo(ref.f) > rad * 0.35 || rot.length() > 1.4 || side.clone().add(across).length() > 18.1) break
          if (across.length() > (i === 1 ? 6 : advance * 1.1)) break
          quality = advance - 0.7 * across.length() - 1.6 * rot.length()
        }
        points.push(result.q)
        prev = result.q
      }
      if (points.length === 2 && quality > high + 0.15) {
        high = quality
        best = { points: [origin, ...points], time: 0, stepTime, reason: reason || 'Repositioning' }
      }
    }
    return best
  }
  // Near full extension the two elbow configurations meet at a straight arm.
  // Progress may initially have the wrong sign on the shorter branch. Cross the
  // straight pose at the elbow rate limit while the other axes hold the lens frame.

  function bendAngle(s) {
    const [, a, b, c] = s.pivots,
      axis = s.axes[2]
    const u = b.clone().sub(a).projectOnPlane(axis),
      v = c.clone().sub(b).projectOnPlane(axis)
    return Math.atan2(axis.dot(u.clone().cross(v)), u.dot(v)) / rad
  }

  function crossExtension(m, q, s, along, side) {
    const bend = bendAngle(s)
    // The calibrated elbow has much more travel on the positive side of
    // straight. For inward requests, use that branch before the short one ends.
    const radial = s.pivots[3].clone().sub(s.pivots[1]).normalize()
    if (bend > 2 || radial.dot(along) >= -0.52) return null
    const stepTime = 1 / 24,
      stride = 90 * stepTime
    const points = [q]
    for (let i = 1; i <= 24; i++) {
      const prev = points.at(-1),
        p = prev.slice()
      p[2] = q[2] + stride * i
      if (p[2] < DIMS[2][0] || p[2] > DIMS[2][1]) break
      for (let iter = 0; iter < 3; iter++) {
        const now = fk(m, p),
          err = motionDelta(now, s)
        const d = V(...err.slice(0, 3))
        // Minimise displacement until the lens returns to the starting plane,
        // then minimise cross-track error and let it advance along the command.
        d.addScaledVector(along, -Math.min(0, d.dot(along)))
        const columns = lensColumns(now).filter((_, j) => j !== 2)
        const { H, g } = taskMatrix(columns, [...d, ...err.slice(3)], [1, 1, 1, 200, 200, 200], along, 0, 0.03)
        // Fix the elbow and redistribute the correction if another joint saturates.
        const limits = []
        for (let j = 0; j < p.length; j++)
          if (j !== 2) {
            const lo = Math.max(jointLimits(m, j)[0], prev[j] - stride)
            const hi = Math.min(jointLimits(m, j)[1], prev[j] + stride)
            const k = j < 2 ? j : j - 1
            limits.push(coordinateFace(columns.length, k, 1, hi - p[j]), coordinateFace(columns.length, k, -1, p[j] - lo))
          }
        const dq = constrainedStep(H, g, limits)
        for (let j = 0; j < p.length; j++) if (j !== 2) p[j] += dq[j < 2 ? j : j - 1]
      }
      const now = fk(m, p),
        d = now.p.clone().sub(s.p),
        gain = d.dot(along)
      const offset = d.addScaledVector(along, -gain)
      if (
        gain < -8 ||
        offset.length() > 10 ||
        side.clone().add(offset).length() > 18.1 ||
        s.f.angleTo(now.f) > rad * 0.3 ||
        s.up.angleTo(now.up) > rad * 0.5 ||
        sweepCheck(m, prev, p).why
      )
        break
      points.push(p)
      if (gain > 4 && i * stride > Math.abs(bend)) {
        return { points, time: 0, stepTime, reason: 'elbow' }
      }
    }
    return null
  }

  function followRoute(m, q, memory, dt) {
    const route = memory.route
    const p = route.points,
      end = p.length - 1
    const t = route.time + dt / route.stepTime
    const elapsed = t > end - 1e-9 ? end : t
    const i = Math.min(end - 1, Math.floor(elapsed))
    const next = p[i].map((v, j) => mix(v, p[i + 1][j], elapsed - i))
    // Both pivot heads correct optical roll after interpolation. A small correction on
    // a saturated axis must not abort and restart the entire elbow crossing.
    if (route.reason === 'elbow') {
      for (let j = 0; j < next.length; j++) next[j] = clamp(next[j], q[j] - 90 * dt, q[j] + 90 * dt)
    }
    route.time = elapsed
    if (elapsed === end) memory.route = null
    if (maxAbs(next.map((v, k) => v - q[k])) > 90 * dt + 1e-7 || sweepCheck(m, q, next).why) {
      memory.route = null
      return null
    }
    return { q: next, assisted: true, reason: route.reason, routing: true }
  }

  // Horizon assist is shared with the standalone simulator. The original solver still
  // chooses the path. Spend spare joint travel on optical roll, even when J6 faces sideways.
  function levelStep(m, q, input, dt, memory, result, zeroRoll) {
    const { travel = 0, slide = 0, lift = 0, pan = 0, tilt = 0, roll = 0 } = input
    const mm = Math.hypot(travel, slide, lift)
    const turn = Math.hypot(pan, tilt)
    if (roll || !memory.start || result.routing || result.retracing || mm + turn < 1e-7) return result

    const ref = memory.start
    const nominal = result.why ? q : result.q
    const s = fk(m, nominal)
    const frame = lookFrame(s)
    const error = angleDiff(zeroRoll, frame.roll)
    const limit = 90 * dt
    if (frame.scale < 0.1 || (!result.why && (Math.abs(error) < 0.01 || nominal === q))) return result
    const cols = lookColumns(s, frame)
    const along = memory.along
    const commit = (next, pose) => {
      ref.heldRoll = horizon(pose)
      memory.prev = next.map((v, j) => (v - q[j]) / dt)
      memory.stop = null
      return { ...result, q: next, why: '', assisted: true }
    }

    // At a hard horizon stop try a small bank only if it buys forward progress.
    // Never trade joint travel limits, collision clearance or the original framing envelope.
    if (result.why) {
      if ((turn && mm) || Math.abs(error) > 9) return result
      const dp = along.clone().multiplyScalar(mm)
      const pitch = Math.cos(frame.roll * rad) * tilt + Math.sin(frame.roll * rad) * pan
      const yaw = frame.scale * (Math.cos(frame.roll * rad) * pan - Math.sin(frame.roll * rad) * tilt)
      const target = [...dp, pitch, yaw, 0]
      const weight = mm ? 3 : 55
      const model = taskMatrix(cols, target, [1, 1, 1, weight, weight, mm ? 5 : 42], along, mm ? 16 : 0, 0.28)
      dampExtension(s, model, along)
      const faces = speedFaces(m, q, limit)
      const allowance = Math.min(9 * dt, mm * 0.15 + turn * 0.3)
      for (const sign of [-1, 1]) faces.push({ a: cols.map((c) => sign * c[5]), b: allowance })
      const next = tryStep(m, q, model, faces).q
      if (next === q || sweepCheck(m, q, next).why) return result
      const pose = fk(m, next)
      const d = lookDelta(s, pose, frame)
      if (Math.abs(d[5]) > allowance + 1e-6 || Math.abs(angleDiff(zeroRoll, horizon(pose))) > 9) return result
      const moved = pose.p.clone().sub(s.p)

      if (mm) {
        const progress = moved.dot(along)
        const drift = pose.p.clone().sub(ref.p).projectOnPlane(along)
        if (progress < 0.08 * mm || progress > 1.02 * mm || moved.projectOnPlane(along).length() > progress) return result
        if (drift.length() > 18 || pose.f.angleTo(ref.f) > 34 * rad || pose.f.angleTo(s.f) > 26 * dt * rad) return result
      } else {
        const progress = d[3] * pitch + d[4] * yaw
        const across = d[3] * yaw - d[4] * pitch
        if (progress < 0.08 * (pitch ** 2 + yaw ** 2) || Math.abs(across) > progress || moved.length() > turn * 4)
          return result
        if (Math.abs(lookFrame(pose).pitch) > 89.5) return result
      }
      return commit(next, pose)
    }

    // Fade as the lens approaches the vertical, where a horizontal bearing is ambiguous.
    const rate = Math.min(21 * dt, 0.3 * mm + 0.78 * turn) * smooth((frame.scale - 0.1) / 0.25)
    const bank = clamp(error * Math.min(1, 6 * dt), -rate, rate)
    const task = taskMatrix(cols, [0, 0, 0, 0, 0, bank], [1, 1, 1, 22, 22, 8], along, 12, 0.3)
    const faces = speedFaces(m, q, limit)
    const step = nominal.map((v, j) => v - q[j])
    for (const face of faces) face.b = clamp(face.b - inner(face.a, step), 0, 35 * dt)
    const correction = constrainedStep(task.H, task.g, faces)
    const positionBudget = Math.min(0.16 * s.p.distanceTo(fk(m, q).p) + 0.32 * turn, 14 * dt)
    const aimBudget = Math.min(0.045 * mm + 0.1 * turn, 4 * dt)

    for (const fraction of [1, 0.5, 0.25, 0.125]) {
      const next = nominal.map((v, j) => v + correction[j] * fraction)
      const pose = fk(m, next)
      const residual = angleDiff(zeroRoll, horizon(pose))
      if (Math.abs(residual) >= Math.abs(error) || Math.abs(angleDiff(residual, error)) > rate + 1e-4) continue
      if (pose.p.distanceTo(s.p) > positionBudget || pose.f.angleTo(s.f) > aimBudget * rad) continue
      if (maxAbs(next.map((v, j) => v - q[j])) > limit + 1e-7 || sweepCheck(m, q, next).why) continue
      return commit(next, pose)
    }
    return result
  }

  const origin = fk('E', home)

  function readouts(q) {
    const s = fk('E', q)
    const d = s.p.clone().sub(origin.p)
    return {
      delta: [origin.right, origin.f, origin.up].map((v) => d.dot(v)),
      height: s.p.z,
      pan: Math.atan2(s.f.dot(origin.right), s.f.dot(origin.f)) / rad,
      tilt: Math.asin(clamp(s.f.dot(origin.up), -1, 1)) / rad,
      roll: angleDiff(horizon(s), horizon(origin))
    }
  }

  return {
    readouts,
    check: (q) => bounds('E', q).why,
    sweep: (a, b, returning) => sweepCheck('E', a, b, returning).why,
    step(q, input, dt, memory, straight, levelHorizon = false) {
      straightOnly = straight
      const result = solveCamera('E', q, input, dt, memory, true)
      if (!levelHorizon || straight) return result
      return levelStep('E', q, input, dt, memory, result, horizon(origin))
    }
  }
}

// Velocity response to input edges. Integrate the quintic step over each actual
// time bin so a brief key press retains its intended travel at different FPS.
export function commandGlide(width = 0.2) {
  const clamp = (x, a, b) => Math.max(a, Math.min(x, b))
  let clock = 0,
    history = []
  function F(x) {
    const u = clamp(x / width, 0, 1)
    return width * u ** 4 * (2.5 - 3 * u + u * u) + Math.max(0, x - width)
  }
  return {
    reset() {
      clock = 0
      history = []
    },
    update(step, dt) {
      if (dt <= 0) return {}
      const t = clock
      clock += dt
      if (Object.keys(step).length) history.push({ a: t, b: clock, step })
      const result = {}
      for (const { a, b, step: cmd } of history) {
        const weight = (F(clock - a) - F(t - a) - F(clock - b) + F(t - b)) / (b - a)
        for (const [k, v] of Object.entries(cmd)) result[k] = (result[k] || 0) + v * weight
      }
      history = history.filter((x) => x.b + width > clock + 1e-10)
      return result
    }
  }
}
