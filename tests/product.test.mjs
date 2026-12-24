import test from 'node:test'
import assert from 'node:assert/strict'
import { access, readFile } from 'node:fs/promises'

import { createMotion } from '../site/demo/motion.js'
import { Simulation } from '../controller/src/session.mjs'

function move(sim, input, count = 5) {
  let pose
  for (let i = 0; i < count; i++) pose = sim.step(input, 0.05)
  return pose
}

test('the site includes the advertised products, finishes, poses and demo resources', async () => {
  const root = new URL('../site/', import.meta.url)
  const html = await readFile(new URL('index.html', root), 'utf8')
  const variants = [...html.matchAll(/data-(color|pose)="(\w+)"/g)]
  const colors = variants.filter((m) => m[1] === 'color').map((m) => m[2])
  const poses = variants.filter((m) => m[1] === 'pose').map((m) => m[2])
  assert.equal(colors.length, 4)
  assert.equal(poses.length, 3)

  const paths = [
    ...colors.map((color) => 'product/' + color + '.webp'),
    'product/player.js',
    'product/player-license.txt',
    'product/tilto.glb',
    'product/NOTICE.txt',
    'product/tilto.mp4',
    'demo/index.html',
    'demo/arm-model.js',
    'demo/model/arm.json',
    'downloads/index.html',
    'meetings/index.html',
    'demo/room/library.webp',
    'demo/room/gallery.webp',
    'demo/room/windows.webp'
  ]

  for (const color of colors) {
    const suffix = color === 'pearl' ? '' : '-' + color

    for (const preview of [...poses, 'receiver', 'receiver-ru']) {
      paths.push('product/' + preview + suffix + '.webp')
    }
  }

  await Promise.all(paths.map((name) => access(new URL(name, root))))

  for (const route of ['/demo/', '/downloads/', '/meetings/']) assert.ok(html.includes('href="' + route + '"'))
})

test('camera travel axes follow the Receiver and roll needs an explicit override', () => {
  for (const [axis, index] of [
    ['forward', 1],
    ['right', 0],
    ['up', 2]
  ]) {
    for (const sign of [-1, 1]) {
      const pose = move(createMotion(), { [axis]: sign })
      assert.ok(pose.delta[index] * sign > 3, axis + ' at ' + sign)
      assert.ok(pose.gap > 0)
    }
  }

  const sim = createMotion()
  const origin = sim.pose()
  assert.deepEqual(move(sim, { roll: 1 }), origin)
  assert.ok(move(sim, { roll: 1, autoRoll: false }).roll > 5)
})

test('the demo tracks the Board at full speed even when frames take 150 ms', () => {
  const sim = createMotion()
  const board = new Simulation()
  board.command({ action: 'acquire' })
  board.command({ keys: ['KeyW'], speed: 1, levelHorizon: true, dx: 0, dy: 0 })

  for (let i = 0; i < 36; i++) board.step(1 / 60)
  for (let i = 0; i < 4; i++) sim.step({ forward: 1 }, 0.15)

  assert.ok(sim.pose().q.every((angle, i) => Math.abs(angle - board.joints[i]) < 0.001))
})

test('Return to start eases through the Board trajectory and can be interrupted', () => {
  const sim = createMotion()
  const start = sim.pose()
  const moved = move(sim, { forward: 1 }, 14)

  assert.deepEqual(sim.step({ action: 'reset' }, 0).q, moved.q)

  const partway = sim.step({}, 0.1)
  assert.ok(partway.delta[1] > 0 && partway.delta[1] < moved.delta[1])
  assert.ok(sim.moving())
  sim.hold()
  assert.deepEqual(sim.step({}, 0.05).q, partway.q)
  sim.step({ action: 'reset' }, 0)

  for (let i = 0; i < 100 && sim.moving(); i++) sim.step({}, 0.05)

  assert.deepEqual(sim.pose(), start)
  assert.equal(sim.moving(), false)
})

test('moving the captured mouse up and right is the inverse of grabbing the room', () => {
  for (const look of [false, true]) {
    const sim = createMotion()
    sim.step({ look, dx: 70, dy: -80 }, 0.001)

    for (let i = 0; i < 100 && sim.moving(); i++) sim.step({ look }, 0.02)

    const sign = look ? 1 : -1
    assert.ok(sim.pose().tilt * sign > 3 && sim.pose().pan * sign > 3)
    assert.equal(sim.moving(), false)
  }
})

test('the tabletop can be inspected with tilt and forward travel', () => {
  const sim = createMotion()
  const down = move(sim, { tilt: -1 }, 30)
  const near = move(sim, { forward: 1 }, 18)
  assert.ok(down.tilt < -40)
  assert.ok(near.delta[1] > down.delta[1] + 30)
  assert.ok(near.height < down.height && near.gap > 0)
  assert.ok(Math.abs(near.roll) < 1)
})

test('pan passes a full turn in either direction and maximum speed stays capped', () => {
  for (const direction of [1, -1]) {
    const sim = createMotion()
    const pose = move(sim, { pan: direction }, 215)
    assert.ok(-pose.q[5] * direction > 360)
    assert.ok(pose.gap > 0)
  }
  assert.deepEqual(move(createMotion(), { right: 1, speed: 3 }), move(createMotion(), { right: 1, speed: 1 }))
})
