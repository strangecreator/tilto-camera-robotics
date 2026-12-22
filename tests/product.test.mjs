import test from 'node:test'
import assert from 'node:assert/strict'
import { access, readFile } from 'node:fs/promises'

import { createMotion } from '../site/demo/motion.js'

function move(sim, input, count = 5) {
  let pose
  for (let i = 0; i < count; i++) pose = sim.step(input, 0.05)
  return pose
}

test('the site includes the advertised products, finishes, poses and demo resources', async () => {
  const root = new URL('../site/', import.meta.url)
  const html = await readFile(new URL('index.html', root), 'utf8')
  const variants = [...html.matchAll(/data-(color|pose)="(\w+)"/g)]
  assert.equal(variants.filter((m) => m[1] === 'color').length, 4)
  assert.equal(variants.filter((m) => m[1] === 'pose').length, 3)

  const paths = [
    ...variants.map((m) => 'product/' + m[2] + '.webp'),
    'product/tilto.glb',
    'product/NOTICE.txt',
    'product/tilto.mp4',
    'demo/index.html',
    'downloads/index.html',
    'meetings/index.html',
    'demo/room/library.webp',
    'demo/room/gallery.webp',
    'demo/room/windows.webp'
  ]
  await Promise.all(paths.map((name) => access(new URL(name, root))))
  for (const route of ['/demo/', '/downloads/', '/meetings/']) assert.ok(html.includes('href="' + route + '"'))
})

test('camera travel axes follow the Receiver and roll needs an explicit override', () => {
  const sim = createMotion()
  const origin = sim.pose()
  for (const [axis, index] of [
    ['forward', 1],
    ['right', 0],
    ['up', 2]
  ]) {
    for (const sign of [-1, 1]) {
      sim.reset()
      const pose = move(sim, { [axis]: sign })
      assert.ok(pose.delta[index] * sign > 3, axis + ' at ' + sign)
      assert.ok(pose.gap > 0)
    }
  }
  assert.deepEqual(sim.reset(), origin)
  assert.deepEqual(move(sim, { roll: 1 }), origin)
  assert.ok(move(sim, { roll: 1, autoRoll: false }).roll > 5)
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
