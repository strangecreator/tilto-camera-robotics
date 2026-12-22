import * as T from '../product/three.js'

// All coordinates use the arm's millimetre reference frame with Z up and the desk at Z = 0.
const V = (...args) => new T.Vector3(...args)
const clamp = T.MathUtils.clamp

function tex(w, h, draw) {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  draw(c.getContext('2d'), w, h)
  const map = new T.CanvasTexture(c)
  map.colorSpace = T.SRGBColorSpace
  map.anisotropy = 4
  return map
}

function gradient(c, w, h, colors, x = 0) {
  const g = c.createLinearGradient(0, 0, x ? w : 0, x ? 0 : h)
  colors.forEach((v, i) => g.addColorStop(i / (colors.length - 1), v))
  c.fillStyle = g
  c.fillRect(0, 0, w, h)
}

let seed = 192

function rand() {
  seed = (seed * 16807) % 2147483647
  return seed / 2147483647
}

function rounded(size, r, div = 4) {
  const v = new T.BoxGeometry(...size, div * 2 + 1, div * 2 + 1, div * 2 + 1)
  if (!r) return v
  const p = v.attributes.position,
    n = v.attributes.normal
  r = Math.min(r, ...size.map((x) => x * 0.499))
  for (let i = 0; i < p.count; i++) {
    const a = V().fromBufferAttribute(p, i),
      b = a.toArray()
    for (let j = 0; j < 3; j++) {
      const edge = size[j] / 2 - r
      b[j] =
        Math.abs(b[j]) >= size[j] / 2 - 0.001
          ? (Math.sign(b[j]) * size[j]) / 2
          : Math.sign(b[j]) * edge + (r * b[j]) / (size[j] / 2)
    }
    a.set(...b)
    const o = V(...b.map((x, j) => clamp(x, -size[j] / 2 + r, size[j] / 2 - r)))
    const y = a.sub(o).normalize()
    p.setXYZ(i, ...o.addScaledVector(y, r))
    n.setXYZ(i, ...y)
  }
  return v
}
const standard = (color, roughness = 0.68, metalness = 0, more = {}) =>
  new T.MeshStandardMaterial({ color, roughness, metalness, ...more })
const flat = (color, opts = {}) => new T.MeshBasicMaterial({ color, ...opts })

function mesh(g, mat, pos, par) {
  const obj = new T.Mesh(g, mat)
  obj.position.set(...pos)
  par.add(obj)
  return obj
}
const unitBox = new T.BoxGeometry()

function box(par, mat, pos, s, r = 0) {
  const o = mesh(r ? rounded(s, r, 2) : unitBox, mat, pos, par)
  if (!r) o.scale.set(...s)
  return o
}

function rod(par, mat, a, b, r, r2 = r, sides = 20) {
  const delta = V(...b).sub(V(...a))
  const o = mesh(new T.CylinderGeometry(r2, r, delta.length(), sides), mat, V(...a).lerp(V(...b), 0.5), par)
  o.quaternion.setFromUnitVectors(V(0, 1, 0), delta.normalize())
  return o
}

function plane(par, mat, center, w, h, rx = 0, ry = 0, rz = 0) {
  const o = mesh(new T.PlaneGeometry(w, h), mat, center, par)
  o.rotation.set(rx, ry, rz, 'ZYX')
  return o
}
const lightTex = tex(128, 128, (c) => {
  const g = c.createRadialGradient(64, 64, 0, 64, 64, 64)
  for (const [p, a] of [
    [0, 1],
    [0.27, 0.68],
    [0.62, 0.2],
    [1, 0]
  ])
    g.addColorStop(p, 'rgba(255,255,255,' + a + ')')
  c.fillStyle = g
  c.fillRect(0, 0, 128, 128)
})

function aura(color, opacity) {
  return flat(color, { map: lightTex, transparent: true, opacity, depthWrite: false, side: T.DoubleSide })
}

function joinStatic(group) {
  // Reduce draw calls for the large number of fixed architectural details.
  group.updateMatrixWorld(true)
  const bins = new Map()
  group.traverse((o) => {
    if (!o.isMesh) return
    if (!bins.has(o.material)) bins.set(o.material, [])
    bins.get(o.material).push(o)
  })
  const dst = new T.Group()
  for (const [mat, objs] of bins) {
    const len = objs.reduce((n, o) => n + o.geometry.attributes.position.count, 0)
    const p = new Float32Array(3 * len),
      n = new Float32Array(3 * len),
      uv = new Float32Array(2 * len),
      idx = []
    let base = 0
    for (const obj of objs) {
      const g = obj.geometry.clone().applyMatrix4(obj.matrixWorld)
      p.set(g.attributes.position.array, base * 3)
      n.set(g.attributes.normal.array, base * 3)
      if (g.attributes.uv) uv.set(g.attributes.uv.array, base * 2)
      if (g.index) for (const i of g.index.array) idx.push(i + base)
      else for (let j = 0; j < g.attributes.position.count; j++) idx.push(j + base)
      base += g.attributes.position.count
    }
    const geo = new T.BufferGeometry()
    geo.setIndex(idx)
    for (let [name, a, k] of [
      ['position', p, 3],
      ['normal', n, 3],
      ['uv', uv, 2]
    ])
      geo.setAttribute(name, new T.BufferAttribute(a, k))
    mesh(geo, mat, [0, 0, 0], dst)
  }
  return dst
}

// The walls use the elevations from the original TILTO room study. Objects on the
// table are meshes so that parallax follows the lens when the arm moves.
function boardroom(walls) {
  seed = 192
  const room = new T.Group(),
    table = new T.Group()
  const bronze = standard('#976237', 0.38, 0.54),
    brass = standard('#dca758', 0.27, 0.53)
  const trim = standard('#391e14', 0.39),
    ebony = standard('#1d1714', 0.32)
  const warm = flat('#ffe4a8'),
    milk = flat('#fff6de')
  const wall = (key, point, w, angle) => {
    const mat = flat('#fff9f1', { map: walls[key] })
    plane(room, mat, point, w + 4, 3100, Math.PI / 2, 0, angle)
  }
  wall('gallery', [-60, -5030, 790], 6180, Math.PI)
  wall('library', [-60, 2010, 790], 6180, 0)
  wall('library', [3030, -1510, 790], 7040, -Math.PI / 2)
  wall('windows', [-3150, -1510, 790], 7040, Math.PI / 2)
  const grain = tex(1024, 2048, (c, w, h) => {
    gradient(c, w, h, ['#4d2717', '#753b20', '#5d2c19', '#6a361d', '#572915', '#733d20', '#552615'], 1)
    for (let i = 0; i < 6300; i++) {
      const x = rand() * w
      c.beginPath()
      c.moveTo(x, 0)
      c.bezierCurveTo(x + 8 * Math.sin(x * 0.042) + rand() * 3, h * 0.29, x - 6 * Math.sin(x * 0.07), h * 0.6, x + rand() * 2, h)
      c.strokeStyle = rand() < 0.52 ? '#260b0315' : '#edb2650e'
      c.lineWidth = 0.25 + rand() ** 3 * 1.6
      c.stroke()
    }
    for (let x = 0; x < w; x += 128) {
      c.fillStyle = '#280e0660'
      c.fillRect(x, 0, 1.5, h)
      c.fillStyle = '#ffae7730'
      c.fillRect(x + 1.5, 0, 0.8, h)
    }
    c.save()
    c.translate(w / 2, h / 2)
    c.rotate(-0.43)
    c.filter = 'blur(27px)'
    for (let i = -1; i <= 1; i++) {
      c.fillStyle = '#ffc37530'
      c.fillRect(-1200, 690 * i - 188, 2300, 376)
      c.fillStyle = '#34130533'
      c.fillRect(-1200, 690 * i - 12, 2300, 24)
    }
    c.restore()
  })
  const speckle = tex(384, 384, (c, w, h) => {
    c.fillStyle = '#deddda'
    c.fillRect(0, 0, w, h)
    for (let i = 0; i < 16000; i++) {
      c.fillStyle = rand() > 0.5 ? '#ffffff66' : '#43302a44'
      c.fillRect(rand() * w, rand() * h, 1.6, 1.4)
    }
  })
  const leather = standard('#99532b', 0.48, 0.02, { map: speckle, bumpMap: speckle, bumpScale: 0.048 })
  const green = standard('#204738', 0.61, 0.08, { map: speckle, bumpMap: speckle, bumpScale: 0.035 })
  const suede = standard('#113932', 0.74),
    seal = standard('#472717', 0.53)
  const parquet = tex(1024, 1024, (c, w, h) => {
    c.fillStyle = '#1f1611'
    c.fillRect(0, 0, w, h)
    c.translate(320, 320)
    c.rotate(Math.PI * 0.25)
    for (let i = -12; i <= 12; i++)
      for (let j = -4; j <= 4; j++) {
        const x = j * 448 + (i % 2) * 224,
          y = i * 64
        c.fillStyle = 'hsl(22,38%,' + (14 + rand() * 9) + '%)'
        c.fillRect(x, y, 447, 63)
        for (let a = 0; a < 90; a++) {
          c.fillStyle = rand() < 0.5 ? '#12090715' : '#f7cd8b08'
          c.fillRect(x + rand() * 190, y + rand() * 62, 240, 1.3)
        }
      }
  })
  parquet.wrapS = parquet.wrapT = T.RepeatWrapping
  parquet.repeat.set(3.2, 3.8)
  plane(room, standard('#efe0ca', 0.82, 0, { map: parquet }), [-60, -1510, -759], 6180, 7040)
  plane(room, aura('#110903', 0.88), [-30, -1210, -757], 4720, 6000)
  for (const x of [-3040, 2900]) plane(room, aura('#0c0806', 0.81), [x, -1400, -756], 2100, 12000)
  for (const y of [-4920, 1900]) plane(room, aura('#110904', 0.8), [-60, y, -756], 13000, 1800)
  // Recessed ceiling panels with brass stringing and two illuminated pendants.
  const ceiling = standard('#876d53', 0.94),
    cove = standard('#4d3221')
  box(room, ceiling, [-60, -1510, 2360], [6200, 7060, 48])
  for (let k = -2; k <= 2; k++) {
    for (let i = 0; i < 2; i++) {
      const material = i ? cove : trim,
        z = i ? 2305 : 2327,
        depth = i ? 78 : 142
      box(room, material, [-60 + k * 1500, -1510, z], [depth, 7040, 42])
      box(room, material, [-60, -1510 + k * 1700, z], [6180, depth, 42])
    }
  }
  const ring = (par, mat, p, r, t = 3) => mesh(new T.TorusGeometry(r, t, 6, 64), mat, p, par)
  for (const y of [-1470, -3150]) {
    const z = 1860
    rod(room, bronze, [-60, y, 2260], [-60, y, 2315], 148)
    for (const [r, d] of [
      [462, 0],
      [280, -118]
    ]) {
      for (const h of [-31, 31]) ring(room, brass, [-60, y, z + d + h], r, 9)
      ring(room, warm, [-60, y, z + d], r - 10, 26)
      const n = r > 350 ? 60 : 36
      for (let j = 0; j < n; j++) {
        const a = (2 * Math.PI * j) / n,
          x = Math.sin(a),
          b = Math.cos(a)
        const point = (h) => [-60 + (r + 3) * x, y + (r + 3) * b, z + d + h]
        rod(room, j % 3 ? milk : brass, point(-31), point(31), j % 3 ? 7 : 4, undefined, 8)
        if (j % (n / 4) === 0) rod(room, bronze, point(31), [-60 + x * 122, y + b * 122, 2260], 4)
      }
    }
    plane(room, aura('#ffba53', 0.39), [-60, y, 2270], 2450, 2080)
  }
  // Bent back, welt and studs follow the same curved shell.

  const makeChair = (x, y, a, end = false) => {
    const seat = new T.Group()
    room.add(seat)
    seat.position.set(x, y, 0)
    seat.rotation.z = a
    const hide = end ? suede : leather
    const back = (mat, w, d, h, off, z, r) => {
      const geo = rounded([w, d, h], r, 3),
        p = geo.attributes.position
      for (let i = 0; i < p.count; i++) {
        const u = p.getX(i) / 245
        p.setY(i, p.getY(i) + 53 * u * u - p.getZ(i) * 0.095)
      }
      const uv = geo.attributes.uv
      for (let i = 0; i < uv.count; i++) uv.setXY(i, 0.5 + p.getX(i) / w, 0.5 + p.getZ(i) / h)
      geo.computeVertexNormals()
      mesh(geo, mat, [0, off, z], seat)
    }
    back(trim, 516, 76, 734, -184, 68, 35)
    back(hide, 505, 88, 724, -163, 68, 43)
    back(seal, 458, 68, 666, -136, 76, 33)
    back(hide, 452, 78, 661, -133, 75, 38)
    box(seat, hide, [0, 38, -277], [504, 498, 116], 47)
    box(seat, trim, [0, 38, -342], [504, 498, 40], 14)
    for (let side of [-1, 1]) {
      const x = side * 246
      box(seat, trim, [x, 40, -81], [49, 440, 48], 20)
      box(seat, hide, [x, 47, -61], [53, 400, 34], 16)
      rod(seat, trim, [x, 212, -310], [x, 212, -88], 16)
      rod(seat, brass, [x, 212, -188], [x, 212, -177], 19)
      for (let h = -174; h < 380; h += 23)
        mesh(new T.SphereGeometry(5, 8, 6), brass, [side * 232, -80 - (h - 68) * 0.095, h], seat)
      for (let j of [-1, 1]) rod(seat, trim, [x, j * 227, -759], [x * 0.86, j * 195, -350], 17, 27)
    }
  }
  const ink = aura('#120700', 0.68)
  const shadow = (x, y, w, d) => plane(room, ink, [x, y, 0.6], w, d)
  const paper = standard('#e7cda2', 0.88),
    edge = standard('#b88a51', 0.54, 0.19)
  function folio(x, y, a) {
    const g = new T.Group()
    room.add(g)
    g.position.set(x, y, 0)
    g.rotation.z = a
    box(g, ebony, [0, 0, 4], [498, 342, 7], 3)
    box(g, green, [0, 0, 9], [496, 340, 6], 3)
    for (const sign of [-1, 1]) {
      for (let inset of [0, 6]) {
        box(g, edge, [sign * (234 - inset), 0, 12.4], [inset ? 1 : 2, 310 - inset * 2, 0.7])
        box(g, edge, [0, sign * (155 - inset), 12.4], [468 - inset * 2, inset ? 1 : 2, 0.7])
      }
    }
    box(g, trim, [-15, 0, 17], [200, 260, 9], 3)
    box(g, paper, [-15, 0, 25], [197, 256, 7], 2)
    box(g, suede, [-15, 0, 30], [201, 260, 4], 2)
    box(g, bronze, [44, 0, 32.4], [5, 259, 1])
    rod(g, ebony, [127, -81, 19], [127, 67, 19], 6)
    rod(g, brass, [127, 66, 19], [127, 85, 19], 6, 1)
    for (let yy of [-80, -34]) rod(g, brass, [127, yy, 19], [127, yy + 5, 19], 6.4)
    shadow(x, y, a ? 650 : 830, a ? 830 : 650)
  }
  // Window environment from the same room supplies small glass highlights.
  const glass = new T.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: T.DoubleSide,
    uniforms: { pane: { value: walls.windows } },
    vertexShader: `varying vec3 n; varying vec3 v;
    void main(){vec4 world=modelMatrix*vec4(position,1.);v=cameraPosition-world.xyz;
      n=mat3(modelMatrix)*normal;gl_Position=projectionMatrix*viewMatrix*world;}`,
    fragmentShader: `varying vec3 n; varying vec3 v;uniform sampler2D pane;
    void main(){
      vec3 N=normalize(n),V=normalize(v),R=reflect(-V,N);
      float fres=pow(1.-abs(dot(N,V)),3.);
      vec3 reflection=texture2D(pane,vec2(fract(atan(R.y,R.x)*.59+.4),clamp(.45+.53*R.z,0.,1.))).rgb;
      gl_FragColor=vec4(reflection*.93+vec3(.025,.034,.04),.095+.61*fres+.16*reflection.r);
      #include <colorspace_fragment>
    }`
  })
  function vessel(x, y, form) {
    const shape = form.map(([x, z]) => new T.Vector2(x, z))
    const cup = mesh(new T.LatheGeometry(shape, 32), glass, [x, y, 6], room)
    cup.rotation.x = Math.PI / 2
    rod(room, bronze, [x, y, 1], [x, y, 4], 52)
    rod(room, green, [x, y, 4], [x, y, 6], 49)
    ring(room, glass, [x, y, 12], form[0][0], 3)
    shadow(x + 8, y - 6, 165, 150)
  }
  const tumbler = [
    [32, 1],
    [36, 4],
    [39, 88],
    [38, 92],
    [36, 91],
    [33, 12],
    [0, 11]
  ]
  for (let i = 0; i < 4; i++)
    for (let side of [-1, 1]) {
      const y = -1040 - 744 * i
      makeChair(side * 1030, y, (side * Math.PI) / 2)
      folio(side * 520, y, (side * Math.PI) / 2)
      if (i > 0) vessel(side * 266, y - 151 * side, tumbler)
    }
  makeChair(0, -4010, 0, true)
  folio(0, -3490, 0)
  // Table top and its clamping edge share z=0 with the motion envelope.
  box(table, trim, [0, -1850, -31], [1520, 3820, 56], 16)
  box(table, bronze, [0, -1850, -21], [1521, 3821, 4], 2)
  box(table, trim, [0, -1850, -66], [1440, 3740, 40], 10)
  for (const y of [-505, -3120]) {
    box(table, trim, [0, y, -421], [1040, 155, 674], 20)
    box(table, bronze, [0, y, -730], [1130, 235, 55], 15)
  }
  const top = standard('#ffecd8', 0.56, 0.19, { map: grain })
  box(table, top, [0, -1850, -4], [1514, 3814, 8], 3).receiveShadow = true
  for (let s of [-1, 1])
    for (let inset of [0, 7]) {
      box(table, bronze, [s * (719 - inset), -1850, 0.12], [inset ? 1 : 3, 3738 - 2 * inset, 0.23])
      box(table, bronze, [0, -1850 + s * (1869 - inset), 0.12], [1438 - inset * 2, inset ? 1 : 3, 0.23])
    }

  return { table, backdrop: joinStatic(room), top }
}

// Project a blurred, low-resolution mirror of the room onto the polished table.
function reflections(renderer, surface) {
  const mirrored = new T.PerspectiveCamera()
  const rt = new T.WebGLRenderTarget(320, 320, { minFilter: T.LinearMipmapLinearFilter, generateMipmaps: true })
  const projection = new T.Matrix4()
  surface.onBeforeCompile = (shader) => {
    shader.uniforms.reflected = { value: rt.texture }
    shader.uniforms.projectMirror = { value: projection }
    shader.vertexShader =
      'varying vec4 reflectionUV;uniform mat4 projectMirror;\n' +
      shader.vertexShader.replace(
        '#include <project_vertex>',
        '#include <project_vertex>\nreflectionUV=projectMirror*modelMatrix*vec4(transformed,1.);'
      )
    shader.fragmentShader =
      'varying vec4 reflectionUV;uniform sampler2D reflected;\n' +
      shader.fragmentShader.replace(
        '#include <opaque_fragment>',
        `
      vec2 uvMirror=(reflectionUV.xy/reflectionUV.w)*.5+.5;
      vec3 glint=texture2D(reflected,clamp(uvMirror,.002,.998),2.1).rgb;
      float gleam=.045+.34*pow(1.-abs(dot(normal,normalize(vViewPosition))),3.);
      if(reflectionUV.w>0.)outgoingLight=mix(outgoingLight,glint*vec3(1.,.88,.75),gleam);
      #include <opaque_fragment>`
      )
  }
  return {
    rt,
    draw(scene, cam, table) {
      if (cam.position.z < 0) return
      cam.updateMatrixWorld()
      mirrored.projectionMatrix.copy(cam.projectionMatrix)
      mirrored.position.copy(cam.position)
      mirrored.position.z *= -1
      mirrored.up.copy(V().setFromMatrixColumn(cam.matrixWorld, 1))
      mirrored.up.z *= -1
      const target = cam.getWorldDirection(V())
      target.z *= -1
      mirrored.lookAt(target.add(mirrored.position))
      mirrored.updateMatrixWorld()
      projection.multiplyMatrices(mirrored.projectionMatrix, mirrored.matrixWorldInverse)
      table.visible = false
      renderer.setRenderTarget(rt)
      renderer.render(scene, mirrored)
      renderer.setRenderTarget(null)
      table.visible = true
    }
  }
}

function enamel(material) {
  material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <opaque_fragment>',
      `
      vec3 inWorld=inverseTransformDirection(normal,viewMatrix);
      vec3 toEye=inverseTransformDirection(normalize(vViewPosition),viewMatrix);
      vec3 reflected=reflect(-toEye,inWorld);
      vec3 localPos=(vec4(-vViewPosition,0.0)*viewMatrix).xyz+cameraPosition;
      float fres=pow(1.-clamp(dot(toEye,inWorld),0.,1.),3.);
      float stripe=dot(reflected,normalize(vec3(.78,.68,0.)));
      float large=1.-smoothstep(.20,.7,abs(stripe));
      float soft=1.-smoothstep(.22,.32,abs(stripe));
      float crossbar=.4+.6*smoothstep(.03,.095,abs(stripe-.08));
      float panes=smoothstep(-.4,.15,reflected.y)*smoothstep(-.72,-.37,reflected.z)*(1.-smoothstep(.35,.8,reflected.z));
      float edge=1.-smoothstep(.016,.09,abs(dot(reflected,normalize(vec3(-.72,.69,0.)))));
      float grain=fract(43423.133*inWorld.z+sin(dot(floor(localPos*2.85),vec3(3.256,7.125,2.426)))*7622.);
      outgoingLight*=.99+.025*grain-.31*smoothstep(.966,.999,grain);
      outgoingLight+=vec3(.69,.85,.98)*panes*(large*.055+soft*crossbar*.13);
      outgoingLight+=vec3(.91,.70,.53)*(.08*edge+.20*fres);
      #include <opaque_fragment>
    `
    )
  }
  return material
}

function desk(scene) {
  const props = new T.Group()

  const gold = standard('#dca357', 0.31, 0.45)
  const cream = standard('#ecddc3', 0.78)
  const plinth = new T.Group()
  plinth.position.set(-246, -1290, 0)
  props.add(plinth)
  plane(plinth, aura('#120700', 0.88), [0, 0, 0.4], 360, 280)
  function addBook(z, h, c, offset, angle, w, d) {
    const g = new T.Group()
    plinth.add(g)
    g.position.set(offset, 0, z)
    g.rotation.z = angle
    const cover = standard(c, 0.58)
    box(g, cover, [0, 0, 1.3], [w, d, 2.6], 1.2)
    box(g, cream, [-0.5, 0, h * 0.5], [w - 5, d - 5, h - 5], 1.2)
    box(g, cover, [0, 0, h - 1.3], [w, d, 2.6], 1.2)
    box(g, cover, [1 - w / 2, 0, h * 0.5], [6, d, h], 2)
    for (let i = 0; i < 2; i++)
      for (let j of [-1, 1]) {
        const inset = 5 + i * 2.2,
          lin = i ? 0.4 : 0.9
        box(g, gold, [j * (w / 2 - inset), 0, h + 0.04], [lin, d - 2 * inset, 0.1])
        box(g, gold, [0, j * (d / 2 - inset), h + 0.04], [w - 2 * inset, lin, 0.1])
        box(g, gold, [1 - w / 2, j * (d / 2 - 9 - i * 3.1), h * 0.5], [6.5, 1.2, h - 1], 0.54)
      }
  }
  addBook(0, 40, '#532123', 2, 0.065, 188, 153)
  addBook(40, 29, '#182c32', -7, -0.112, 168, 142)
  addBook(69, 32, '#164035', 0, 0.04, 164, 136)
  plane(plinth, aura('#120700', 0.88), [0, 0, 101.24], 140, 130)
  // Enamel cup. Continuous turned section with hollow interior and rolled lip.
  const g = new T.Group()
  plinth.add(g)
  g.position.z = 101.24
  const body = enamel(standard('#de7826', 0.27, 0.04))
  const lip = standard('#27363c', 0.24, 0.23),
    inside = standard('#eee5ca', 0.33)
  function turn(group, mat, section) {
    const o = mesh(
      new T.LatheGeometry(
        section.map(([x, z]) => new T.Vector2(x, z)),
        96
      ),
      mat,
      [0, 0, 0],
      group
    )
    o.rotation.x = Math.PI / 2
    return o
  }
  turn(g, body, [
    [0, 0],
    [29, 0],
    [31, 0.4],
    [33, 1.25],
    [34.6, 2.6],
    [35.8, 5],
    [36.3, 9],
    [37.25, 79],
    [37.5, 82],
    [38, 83]
  ])
  turn(g, inside, [
    [37, 84],
    [34.7, 82],
    [33.9, 10],
    [32.5, 6],
    [29, 4],
    [0, 4]
  ])
  const ring = (group, mat, z, r, t) => mesh(new T.TorusGeometry(r, t, 12, 100), mat, [0, 0, z], group)
  ring(g, lip, 83.8, 36.98, 2.05)
  ring(g, lip, 5.8, 35.42, 1.06)
  ring(g, gold, 79, 37.31, 0.35)
  const mugPath = new T.CatmullRomCurve3(
    [
      [34, 64],
      [48, 67],
      [59, 63],
      [64, 52],
      [61, 37],
      [50, 24],
      [35, 20]
    ].map(([x, z]) => V(x, 0, z))
  )
  mesh(new T.TubeGeometry(mugPath, 60, 5.6, 18, false), body, [0, 0, 0], g)
  for (const z of [64, 20]) mesh(new T.SphereGeometry(7.7, 24, 16), body, [33, 0, z], g)
  const coffee = standard('#3c1b09', 0.18, 0.21)
  rod(g, coffee, [0, 0, 74], [0, 0, 76], 34.72, 34.72, 96)
  ring(g, standard('#ab6c37', 0.36), 76, 34.33, 0.4)
  g.rotation.z = 0.38

  chess(props)

  scene.add(...lamp(props))
  const model = joinStatic(props)
  model.traverse((o) => {
    if (o.isMesh && o.material.isMeshStandardMaterial) {
      o.castShadow = true
      o.receiveShadow = true
    }
  })
  scene.add(model)
}

// The board sits below the initial view. A downward tilt reveals a small endgame.
function chess(parent) {
  const board = new T.Group()
  board.position.set(-77, -620, 0)
  board.rotation.z = 0.12
  parent.add(board)
  const walnut = standard('#3e2016', 0.4)
  const brass = standard('#c9974b', 0.36, 0.41)
  const pale = standard('#edcca0', 0.4)
  const deep = standard('#813f24', 0.43)
  plane(board, aura('#120700', 0.9), [0, 0, 0.4], 495, 480)
  box(board, walnut, [0, 0, 9], [322, 322, 18], 5)
  box(board, brass, [0, 0, 6], [323, 323, 2], 0.8)
  box(board, brass, [0, 0, 18], [292, 292, 1.3])
  for (let i = 0; i < 8; i++) {
    for (let j = 0; j < 8; j++) {
      box(board, (i + j) % 2 ? pale : deep, [(i - 3.5) * 36, (j - 3.5) * 36, 19], [36, 36, 1.7])
    }
  }

  const ivory = enamel(standard('#f7e4c5', 0.34))
  const ebony = enamel(standard('#271619', 0.32))
  const shadow = aura('#120600', 0.96)
  const profiles = {
    pawn: [
      [0, 0],
      [10, 0],
      [12, 2],
      [11, 5],
      [8, 8],
      [6, 11],
      [4, 21],
      [8, 23],
      [8, 25],
      [4, 27],
      [0, 28]
    ],
    rook: [
      [0, 0],
      [13, 0],
      [15, 2],
      [14, 6],
      [10, 10],
      [9, 14],
      [7, 32],
      [11, 35],
      [12, 38],
      [12, 43],
      [0, 43]
    ],
    king: [
      [0, 0],
      [14, 0],
      [16, 2],
      [15, 6],
      [11, 10],
      [11, 13],
      [9, 14],
      [5, 38],
      [12, 41],
      [12, 44],
      [7, 45],
      [8, 49],
      [11, 56],
      [8, 58],
      [0, 58]
    ]
  }
  function piece(file, rank, type, finish) {
    const group = new T.Group()
    group.position.set((4.5 - file) * 36, (4.5 - rank) * 36, 19.9)
    board.add(group)
    plane(group, shadow, [1.5, -1, 0.12], 56, 53)
    const profile = profiles[type].map(([r, z]) => new T.Vector2(r, z))
    const body = mesh(new T.LatheGeometry(profile, 32), finish, [0, 0, 0], group)
    body.rotation.x = Math.PI / 2
    if (type === 'king') {
      box(group, finish, [0, 0, 65], [4, 4, 16], 1)
      box(group, finish, [0, 0, 67], [13, 4, 4], 1)
    } else if (type === 'rook') {
      for (let i = 0; i < 6; i++) {
        const a = (i * Math.PI) / 3
        box(group, finish, [9 * Math.cos(a), 9 * Math.sin(a), 45], [5, 6, 5], 0.45).rotation.z = a
      }
    } else {
      mesh(new T.SphereGeometry(7.5, 20, 12), finish, [0, 0, 32], group)
    }
  }

  piece(6, 3, 'king', ivory)
  piece(3, 2, 'rook', ivory)
  piece(2, 5, 'pawn', ivory)
  piece(5, 4, 'pawn', ivory)
  piece(5, 7, 'king', ebony)
  piece(1, 7, 'rook', ebony)
  piece(4, 6, 'pawn', ebony)
  piece(7, 5, 'pawn', ebony)
}

function lamp(parent) {
  const brass = enamel(standard('#dca754', 0.29, 0.49))
  const dark = standard('#58311c', 0.4, 0.42)
  const lantern = new T.Group()
  lantern.position.set(182, -1010, 0)
  parent.add(lantern)
  plane(lantern, aura('#120700', 0.88), [0, 0, 0.4], 360, 280)
  const shaft = (a, b, r, r2 = r, m = brass) => rod(lantern, m, [0, 0, a], [0, 0, b], r, r2, 48)
  shaft(0, 8, 90, 90, dark)
  shaft(8, 12, 91, 91)
  shaft(12, 21, 89, 80, dark)
  shaft(21, 29, 79, 45)
  shaft(29, 34, 41)
  shaft(34, 49, 32, 28, dark)
  shaft(49, 56, 29, 27)
  shaft(56, 300, 18, 16, dark)
  shaft(60, 274, 18.3, 16.9)
  shaft(277, 311, 21, 20)
  shaft(311, 364, 31, 18, dark)
  shaft(322, 328, 30)
  shaft(360, 372, 22)
  shaft(370, 544, 9)
  shaft(532, 548, 11, 7)
  const shade = tex(512, 256, (ctx, w, h) => {
    gradient(ctx, w, h, ['#c4915a', '#ffe2a1', '#fff4cc', '#ffe2a2', '#e1b172'])
    for (let i = 0; i < w; i++) {
      ctx.fillStyle = i % 8 < 3 ? '#f5ae6730' : '#834b2b1d'
      ctx.fillRect(i, 0, 1, h)
    }
    for (let i = 0; i < 11000; i++) {
      ctx.fillStyle = rand() > 0.5 ? '#b0805816' : '#fff4ea27'
      ctx.fillRect(rand() * w, rand() * h, rand() * 6, 1)
    }
  })
  const cloth = flat('#fff1bd', { map: shade, side: T.DoubleSide })
  const hood = new T.CylinderGeometry(97, 141, 174, 64, 1, true).rotateX(Math.PI / 2)
  mesh(hood, cloth, [0, 0, 448], lantern)
  for (const [z, r] of [
    [361, 141],
    [535, 97]
  ]) {
    mesh(new T.TorusGeometry(r, 2.7, 8, 64), brass, [0, 0, z], lantern)
    mesh(new T.TorusGeometry(r + (z === 361 ? -1 : 1), 0.9, 6, 64), dark, [0, 0, z + (z === 361 ? 5 : -5)], lantern)
  }
  rod(lantern, brass, [28, 0, 388], [28, 0, 249], 1.3)
  mesh(new T.SphereGeometry(5, 16, 8), brass, [28, 0, 246], lantern)
  const halo = new T.Sprite(
    new T.SpriteMaterial({ map: lightTex, color: '#ffb34e', depthWrite: false, opacity: 0.27, blending: T.AdditiveBlending })
  )
  halo.scale.set(728, 645, 1)
  halo.position.set(182, -826, 437)
  const light = new T.PointLight('#ffbb64', 142000, 900, 2)
  light.position.set(182, -1010, 390)
  return [halo, light]
}

export async function createRoom(canvas) {
  const loader = new T.TextureLoader()
  const names = ['gallery', 'windows', 'library']
  const walls = {}
  await Promise.all(
    names.map(async (name) => {
      const texture = await loader.loadAsync(new URL('./room/' + name + '.webp', import.meta.url).href)
      texture.colorSpace = T.SRGBColorSpace
      walls[name] = texture
    })
  )

  const render = new T.WebGLRenderer({ canvas, antialias: true, powerPreference: 'low-power' })
  const scene = new T.Scene(),
    eye = new T.PerspectiveCamera(42, 1, 3, 15500)
  scene.background = new T.Color('#c2b9aa')
  const hemi = new T.HemisphereLight('#fff9eb', '#d8beab', 1.14)
  hemi.position.set(0, 0, 1000)
  scene.add(hemi)
  const light = new T.DirectionalLight('#ffefd8', 1.8)
  light.position.set(-1300, 520, 1230)

  // The set stays fixed, so the shadow map only needs one pass.
  render.shadowMap.enabled = true
  render.shadowMap.autoUpdate = false
  render.shadowMap.needsUpdate = true
  render.shadowMap.type = T.PCFSoftShadowMap
  light.castShadow = true
  light.shadow.mapSize.set(1024, 1024)
  Object.assign(light.shadow.camera, { left: -850, right: 850, top: 850, bottom: -850, near: 1, far: 3600 })
  light.shadow.bias = -0.00015
  light.shadow.normalBias = 0.75
  light.target.position.set(0, -920, 0)
  scene.add(light, light.target)
  const rim = new T.DirectionalLight('#c8e5fb', 0.81)
  rim.position.set(270, -900, 370)
  scene.add(rim)

  const { table, backdrop, top } = boardroom(walls)
  scene.add(table, backdrop)
  desk(scene)
  const gloss = reflections(render, top)
  const halfField = Math.tan(T.MathUtils.degToRad(34))

  const draw = (pose, zoom = 1) => {
    const w = canvas.clientWidth,
      h = canvas.clientHeight
    if (!w || !h) return
    const scale = Math.min(devicePixelRatio, 1.45, 1600 / Math.max(w, h))
    const width = Math.max(1, Math.round(w * scale)),
      height = Math.max(1, Math.round(h * scale))
    if (canvas.width !== width || canvas.height !== height) render.setSize(width, height, false)
    eye.position.fromArray(pose.lens)
    eye.up.fromArray(pose.up)
    eye.lookAt(V(...pose.forward).add(eye.position))
    eye.aspect = width / height
    // Match the simulator’s 68° horizontal lens, cropping the sides on narrow screens.
    eye.fov = 2 * T.MathUtils.radToDeg(Math.atan(halfField / Math.max(1.05, eye.aspect)))
    eye.zoom = zoom
    eye.updateProjectionMatrix()
    gloss.draw(scene, eye, table)
    render.render(scene, eye)
  }

  const dispose = () => {
    const resources = new Set(Object.values(walls))
    scene.traverse((o) => {
      if (o.geometry) resources.add(o.geometry)
      if (o.material) {
        resources.add(o.material)
        if (o.material.map) resources.add(o.material.map)
      }
    })
    for (const obj of resources) obj.dispose()
    light.shadow.dispose()
    gloss.rt.dispose()
    render.dispose()
  }
  return { draw, dispose }
}
