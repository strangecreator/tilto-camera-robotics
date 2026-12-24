import * as T from './vendor/three.module.min.js'
import { armPose } from './arm-pose.js'

const phoneGroup = 7

function finishColor({ g, tag }) {
  if (g === 'Phone') {
    if (tag === 'Flash') return 0xfff1cc
    if (tag.startsWith('Lens')) return tag.endsWith('0') ? 0x7d9795 : 0x101919
    if (tag.includes('mock phone')) return 0x365353
    return 0x132327
  }
  if (tag.startsWith('Motor') || tag === 'J5' || tag.endsWith('case')) return 0x364346
  if (tag === 'R24B2' || tag === 'R21E') return 0xb9e8dc
  if (tag.startsWith('Link') || tag.includes('shell') || tag === 'ST-07 • back') return 0xf6faf9
  if (/pad|connector|cushion|plug|TPU/.test(tag)) return 0x304747
  return 0x9caead
}

// Batch the original meshes by rigid frame, separating the reversible phone from the J6 clamp.
async function readParts(signal, color) {
  // A fetch lets the compressed mesh be collected when decoding finishes.
  const response = await fetch(new URL('./model/arm.json', import.meta.url), { signal })
  if (!response.ok) throw new Error('Cannot open arm geometry')
  const { parts, data } = await response.json()
  signal.throwIfAborted()
  let bytes

  if (Uint8Array.fromBase64) bytes = Uint8Array.fromBase64(data)
  else {
    const binary = atob(data)
    bytes = new Uint8Array(binary.length)

    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  }

  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))
  const buffer = await new Response(stream).arrayBuffer()
  signal.throwIfAborted()
  let offset = 0

  const batches = Array.from({ length: phoneGroup + 1 }, () => [])
  for (const part of parts) {
    const { n, count } = part
    const vertices = new Int16Array(buffer, offset, 6 * n)
    offset += 12 * n
    const indices = new Uint16Array(buffer, offset, count)
    offset += 2 * count
    const group = part.g === 'Phone' ? phoneGroup : part.a
    batches[group].push({ vertices, indices, color: new T.Color(color?.(part) ?? finishColor(part)) })
  }
  if (offset !== buffer.byteLength) throw new Error('Unexpected arm mesh length')

  return batches.map(batch => {
    const size = batch.reduce((sum, mesh) => sum + mesh.vertices.length / 6, 0)
    const length = batch.reduce((sum, mesh) => sum + mesh.indices.length, 0)
    const positions = new Float32Array(3 * size)
    const normals = new Float32Array(3 * size)
    const colors = new Uint8Array(3 * size)
    const index = size > 65535 ? new Uint32Array(length) : new Uint16Array(length)

    let vertex = 0
    let element = 0
    for (const { vertices, indices, color } of batch) {
      for (const i of indices) index[element++] = vertex + i
      const rgb = color.toArray().map(c => Math.round(c * 255))
      for (let i = 0; i < vertices.length; i += 6) {
        for (let axis = 0; axis < 3; axis++) {
          positions[3 * vertex + axis] = vertices[i + axis] / 50
          normals[3 * vertex + axis] = vertices[i + 3 + axis] / 1023
          colors[3 * vertex + axis] = rgb[axis]
        }
        vertex++
      }
    }

    const shape = new T.BufferGeometry()
    shape.setIndex(new T.BufferAttribute(index, 1))
    shape.setAttribute('position', new T.BufferAttribute(positions, 3))
    shape.setAttribute('normal', new T.BufferAttribute(normals, 3))
    shape.setAttribute('color', new T.BufferAttribute(colors, 3, true))
    return shape
  })
}

function fieldOfView(phone) {
  const { lens, forward } = armPose([0, 0, 0, 0, 0, 0])

  // A fading cone makes phone pan visible even nearly edge-on.
  const geometry = new T.ConeGeometry(42, 100, 32, 1, true)
  const positions = geometry.getAttribute('position')
  const colors = []
  for (let i = 0; i < positions.count; i++) {
    colors.push(0.24, 1, 0.73, 0.24 * (positions.getY(i) / 100 + 0.5))
  }
  geometry.setAttribute('color', new T.Float32BufferAttribute(colors, 4))
  const beam = new T.MeshBasicMaterial({ transparent: true, vertexColors: true, side: T.DoubleSide, depthWrite: false })
  const direction = new T.Vector3(...forward)
  const cone = new T.Mesh(geometry, beam)
  cone.position.set(...lens).addScaledVector(direction, 50)
  phone.add(cone)
  cone.quaternion.setFromUnitVectors(new T.Vector3(0, -1, 0), direction)
  const ray = new T.BufferGeometry().setFromPoints([new T.Vector3(...lens), new T.Vector3(...lens).addScaledVector(direction, 96)])
  phone.add(new T.Line(ray, new T.LineBasicMaterial({ color: 0x98ffe1, transparent: true, opacity: 0.76 })))
}

export async function createModel(canvas, signal, color) {
  const context = canvas.getContext('webgl2', { alpha: true, antialias: true, powerPreference: 'low-power' })
  if (!context) return null
  let dispose
  signal.addEventListener('abort', () => {
    dispose?.()
    context.getExtension('WEBGL_lose_context')?.loseContext()
  }, { once: true })
  const geometry = await readParts(signal, color)
  signal.throwIfAborted()
  const renderer = new T.WebGLRenderer({ canvas, context, alpha: true, antialias: true })
  const camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.1, 3000)
  camera.up.set(0, 0, 1)
  const scene = new T.Scene()
  const groups = geometry.map(() => new T.Group())
  for (const group of groups) group.matrixAutoUpdate = false
  const finish = new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.62, side: T.DoubleSide })
  geometry.forEach((shape, i) => groups[i].add(new T.Mesh(shape, finish)))
  fieldOfView(groups[phoneGroup])
  scene.add(...groups, new T.HemisphereLight(0xf6ffff, 0x607473, 1.45))

  dispose = () => {
    const materials = new Set()
    scene.traverse(object => {
      object.geometry?.dispose()
      if (object.material) materials.add(object.material)
    })
    for (const material of materials) material.dispose()
    renderer.dispose()
  }

  function light(color, intensity, x, y, z) {
    const source = new T.DirectionalLight(color, intensity)
    source.position.set(x, y, z)
    scene.add(source)
  }
  light(0xfffaf4, 2.05, -4, -3, 6)
  light(0xdafff6, 1.45, 2, 4, 3)
  light(0xd9eeff, 0.6, 3, -2, 1)

  return (pose, { width, height, scale, toward, originX, originY }) => {
    renderer.setViewport(0, 0, canvas.width, canvas.height)
    camera.left = -originX / scale
    camera.right = (width - originX) / scale
    camera.top = originY / scale
    camera.bottom = (originY - height) / scale
    camera.position.set(...toward).multiplyScalar(1200)
    camera.lookAt(0, 0, 0)
    camera.updateProjectionMatrix()
    groups.forEach((group, i) => {
      group.matrix.fromArray(i === phoneGroup ? pose.phoneMatrix : pose.mats[i])
      group.matrixWorldNeedsUpdate = true
    })
    renderer.render(scene, camera)
  }
}
