import { Planner, armPose } from './kinematics.js'

// Same joint travel as the Board simulator. No device or network connection is involved.
const limits = [
  [-105, 105],
  [-104, 98],
  [-80, 100],
  [-98, 86],
  [-90, 90],
  [-Infinity, Infinity]
]

function commands({ forward, right, up, pan, tilt, roll }) {
  const keys = []

  if (up) keys.push('ShiftLeft')
  if (up || forward) keys.push((up || forward) > 0 ? 'KeyW' : 'KeyS')
  if (right) keys.push(right > 0 ? 'KeyD' : 'KeyA')
  if (pan) keys.push(pan > 0 ? 'PanRight' : 'PanLeft')
  if (tilt) keys.push(tilt > 0 ? 'TiltUp' : 'TiltDown')
  if (roll) keys.push(roll > 0 ? 'ArrowLeft' : 'ArrowRight')

  return keys
}

export function createMotion() {
  const planner = new Planner(limits)
  let carry = 0

  function pose() {
    const { q, issue } = planner

    return { ...armPose(q), ...planner.model.readouts(q), q: q.slice(), issue }
  }

  function step(input, dt) {
    const { action, dx = 0, dy = 0, look = false, autoRoll = true, speed = 1 } = input
    planner.receive({ keys: commands(input), dx, dy, look, action, levelHorizon: autoRoll, speed: Math.max(0.1, Math.min(1, speed)) })

    // Run the same 60 Hz clock as the Board. A short frame can otherwise be mistaken for a stalled move.
    carry = (action ? 0 : carry) + dt * 60
    const ticks = Math.floor(carry + 1e-8)
    carry -= ticks

    for (let i = 0; i < ticks; i++) planner.step(1 / 60)

    return pose()
  }

  return {
    pose,
    step,
    moving: () => planner.moving,
    hold() {
      carry = 0
      planner.hold()
    }
  }
}
