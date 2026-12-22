import {
  Scene,
  GLTFLoader,
  OrbitControls,
  DirectionalLight,
  HemisphereLight,
  WebGLRenderer,
  OrthographicCamera,
  NeutralToneMapping,
  Mesh,
  PlaneGeometry,
  ShadowMaterial,
  PCFSoftShadowMap
} from './three.js'

// Linear RGB values from the studio renders, ordered by material.
const parts = ['Shell', 'SoftTouch', 'Drives', 'Phone']
const colors = {
  pearl: [
    [0.956, 0.947, 0.93],
    [0.776, 0.791, 0.839],
    [0.791, 0.815, 0.863],
    [0.991, 0.991, 0.982]
  ],
  sage: [
    [0.248, 0.54, 0.408],
    [0.035, 0.081, 0.066],
    [0.084, 0.19, 0.15],
    [0.275, 0.44, 0.378]
  ],
  clay: [
    [0.705, 0.221, 0.095],
    [0.175, 0.054, 0.035],
    [0.365, 0.088, 0.034],
    [0.84, 0.55, 0.354]
  ],
  graphite: [
    [0.115, 0.133, 0.16],
    [0.018, 0.021, 0.028],
    [0.037, 0.043, 0.057],
    [0.088, 0.103, 0.124]
  ]
}

export async function mountViewer(canvas, signal) {
  const context = canvas.getContext('webgl2', { alpha: true, antialias: true, powerPreference: 'low-power' })
  if (!context) throw new Error('WebGL 2 unavailable')
  const response = await fetch('/product/tilto.glb', { signal })
  if (!response.ok) throw new Error('Model unavailable')
  const { scene: arm } = await new GLTFLoader().parseAsync(await response.arrayBuffer(), '')
  signal.throwIfAborted()

  const scene = new Scene()
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.05, 5)
  const renderer = new WebGLRenderer({ canvas, context, alpha: true, antialias: true })
  renderer.toneMapping = NeutralToneMapping
  renderer.toneMappingExposure = 0.82
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = PCFSoftShadowMap
  renderer.shadowMap.autoUpdate = false
  renderer.shadowMap.needsUpdate = true

  const key = new DirectionalLight(0xfff5e9, 2.35)
  key.position.set(0.49, 1.13, 0.57)
  key.castShadow = true
  key.shadow.mapSize.set(1024, 1024)
  Object.assign(key.shadow.camera, { left: -0.42, right: 0.42, top: 0.55, bottom: -0.37, near: 0.1, far: 3 })
  key.shadow.camera.updateProjectionMatrix()
  key.shadow.normalBias = 0.001
  key.shadow.bias = -0.00025
  const rim = new DirectionalLight(0xabffef, 3.2)
  rim.position.set(-1, 0.6, -0.4)
  const fill = new DirectionalLight(0xcceefc, 1.3)
  fill.position.set(0.3, 0.45, -1)
  const floor = new Mesh(new PlaneGeometry(1.6, 1.6), new ShadowMaterial({ opacity: 0.14 }))
  floor.rotation.x = -Math.PI / 2
  floor.receiveShadow = true

  scene.add(arm, floor, key, rim, fill, new HemisphereLight(0xfcffff, 0x5ca7a7, 1.65))
  const materials = new Map()
  arm.traverse((node) => {
    if (!node.isMesh) return
    node.castShadow = node.receiveShadow = true
    const mat = node.material
    materials.set(mat.name, mat)
    // Keep detail visible on polished edges in the transparent studio.
    mat.metalness = Math.min(mat.metalness, 0.39)
  })

  const controls = new OrbitControls(camera, canvas)
  controls.enablePan = false
  controls.minPolarAngle = 0.09
  controls.maxPolarAngle = Math.PI / 2
  controls.minZoom = 0.7
  controls.maxZoom = 3.5
  controls.target.set(0.004, 0.198, 0.042)
  camera.position.setFromSphericalCoords(1.25, (79 * Math.PI) / 180, (67 * Math.PI) / 180).add(controls.target)
  controls.update()
  controls.saveState()

  function draw() {
    if (!signal.aborted) renderer.render(scene, camera)
  }

  function resize() {
    const { clientWidth: width, clientHeight: height } = canvas
    if (!height || !width) return
    const aspect = width / height
    const half = Math.max(0.255, 0.18 / aspect)
    Object.assign(camera, { left: -half * aspect, right: half * aspect, top: half, bottom: -half })
    camera.updateProjectionMatrix()
    renderer.setSize(width, height, false)
    draw()
  }

  function color(finish) {
    parts.forEach((name, i) => materials.get(name)?.color.fromArray(colors[finish][i]))
    materials.get('Base')?.color.fromArray(colors[finish][3])
    draw()
  }

  function command(action) {
    if (action === 'reset') return controls.reset()
    if (action === 'in' || action === 'out') {
      camera.zoom = Math.max(
        controls.minZoom,
        Math.min(controls.maxZoom, camera.zoom * (action === 'in' ? 1.25 : 0.8))
      )
      camera.updateProjectionMatrix()
    } else {
      const axes = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }
      const [x, y] = axes[action]
      const theta = controls.getAzimuthalAngle() + x * 0.2
      const phi = Math.min(
        controls.maxPolarAngle,
        Math.max(controls.minPolarAngle, controls.getPolarAngle() + y * 0.14)
      )
      camera.position.setFromSphericalCoords(1.25, phi, theta).add(controls.target)
    }
    controls.update()
    draw()
  }

  canvas.addEventListener(
    'keydown',
    (event) => {
      const bindings = { '+': 'in', '=': 'in', '-': 'out', 0: 'reset', Home: 'reset' }
      const action = event.key.startsWith('Arrow') ? event.key : bindings[event.key]
      if (!action || event.ctrlKey || event.metaKey || event.altKey) return
      event.preventDefault()
      command(action)
    },
    { signal }
  )

  controls.addEventListener('change', draw)
  const observer = new ResizeObserver(resize)
  observer.observe(canvas)
  resize()

  function dispose() {
    observer.disconnect()
    controls.dispose()
    scene.traverse((node) => {
      if (!node.isMesh) return
      node.geometry.dispose()
      node.material.dispose()
    })
    key.shadow.dispose()
    renderer.dispose()
  }

  return { color, command, dispose }
}
