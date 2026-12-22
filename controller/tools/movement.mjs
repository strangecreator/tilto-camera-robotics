// Build the standalone simulation from its original single-file export.
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'

const [, , source, output] = process.argv
if (!source || !output) throw Error('Usage: node tools/movement.mjs original.html updated.html')

let page = await readFile(source, 'utf8')
const expected = 'e511800f5c537697ec1d17d4e9e7393f61a0d8881bac2049752055c1986ebd2e'
if (createHash('sha256').update(page).digest('hex') !== expected) throw Error('Expected the original SO101-Movement.html')

const solver = await readFile(new URL('../src/solver.mjs', import.meta.url), 'utf8')
const start = solver.indexOf('  // Horizon assist is shared')
const end = solver.indexOf('  const origin = fk(', start)
if (start < 0 || end <= start) throw Error('Missing horizon solver')
const correction = solver.slice(start, end).replace(/^  /gm, '')

function replace(before, after) {
  if (!page.includes(before) || page.indexOf(before) !== page.lastIndexOf(before))
    throw Error('Unexpected simulator source at ' + before)
  page = page.replace(before, () => after)
}

const marker = 'function advanceCamera(m,q,input,dt,memory={},canRoute=true){'
replace(marker, correction + marker)
replace('const frame=horizon(ref),axial=', 'const frame=ref.heldRoll??horizon(ref),axial=')
replace('next,horizon(ref),limit)', 'next,ref.heldRoll??horizon(ref),limit)')
replace('result.q,horizon(memory.start),90*dt)', 'result.q,memory.start.heldRoll??horizon(memory.start),90*dt)')
replace('target,horizon(memory.start),speed)', 'target,memory.start.heldRoll??horizon(memory.start),speed)')
replace('const bank=horizon(memory.start)*rad', 'const bank=(memory.start.heldRoll??horizon(memory.start))*rad')
replace(
  '  const r=solveCamera(m,q,input,dt,memory,canRoute)',
  `  let r=solveCamera(m,q,input,dt,memory,canRoute)
  if(levelHorizon&&canRoute)r=levelStep(m,q,input,dt,memory,r,horizon(fk(m,homePose(m))))`
)

replace(
  ' </section>\n <section class="drive">',
  `   <div class="row toggles">
    <button id="levelHorizon" class="switch" aria-pressed="true" title="Turn off to use the Roll buttons and arrow keys">Auto roll correction</button>
   </div>
 </section>
 <section class="drive">`
)
replace(
  'let showTrail=false',
  `let showTrail=false,levelHorizon=true
try{levelHorizon=localStorage.getItem('so101.levelHorizon')!=='off'}catch{}`
)
replace(
  "  for(const b of document.querySelectorAll('.cmd')){\n    const locked=b.dataset.k==='zoom'&&!phone(m);b.disabled=locked",
  `  commandAvailability()
}
function commandAvailability(){
  press($('levelHorizon'),levelHorizon)
  for(const b of document.querySelectorAll('.cmd')){
    const locked=(b.dataset.k==='zoom'&&!phone(mode))||(b.dataset.k==='roll'&&levelHorizon)
    b.disabled=locked`
)
replace(
  "  $('glide').onclick=()=>response(true)",
  `  $('levelHorizon').onclick=()=>{
    clear()
    levelHorizon=!levelHorizon
    try{localStorage.setItem('so101.levelHorizon',levelHorizon?'on':'off')}catch{}
    commandAvailability()
  }
  $('glide').onclick=()=>response(true)`
)
replace(
  "  add('roll',down('ArrowLeft')-down('ArrowRight'))",
  "  if(!levelHorizon)add('roll',down('ArrowLeft')-down('ArrowRight'))"
)
replace(
  "      if(e.code.startsWith('Shift'))",
  `      if(e.code.startsWith('Arrow')&&(levelHorizon||e.repeat)){e.preventDefault();return}
      if(e.code.startsWith('Shift'))`
)
replace(
  '      b.onpointerdown=e=>{\n        e.preventDefault();b.setPointerCapture',
  `      b.onpointerdown=e=>{
        if(b.disabled)return
        e.preventDefault();b.setPointerCapture`
)
replace('function nudge(k,sign){', "function nudge(k,sign){\n  if(k==='roll'&&levelHorizon)return")

await writeFile(output, page, { flag: 'wx', mode: 0o600 })
