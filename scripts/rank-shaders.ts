// Ranks every shader by how good it is likely to look and splits them into paid and free.
// Flow: read measurements → drop what cannot be used → score → write data/shader-tiers.json.
// Usage: node scripts/rank-shaders.ts

import { createReadStream, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { readIndex } from './shader-library/indexFile.ts'
import { allowsCommercialUse } from './shader-library/licenses.ts'
import { CODE_FILE, DEFAULT_DATA_DIR, INDEX_FILE, TIERS_FILE } from './shader-library/projectPaths.ts'
import { readParquetRows } from './shader-library/sampleFiles.ts'
import type { ShaderTiers } from './shader-library/tiers.ts'
import type { FullShader, ShaderIndexEntry } from './shader-library/types.ts'

// ===== NAMED CONSTANTS =====

/** Share of the picture that must not be black. Low, so neon on black stays in. */
const SMALLEST_VISIBLE_SHARE = 0.1
const SLOWEST_RENDER_SECONDS = 6
/** Small image files mean flat pictures: a plain shape or a single color. */
const PLAINEST_BYTES_PER_IMAGE = 25_000
/** Very large files mean static noise rather than a picture. */
const NOISIEST_BYTES_PER_IMAGE = 480_000
const PAID_MINIMUM_SCORE = 5
const FREE_MINIMUM_SCORE = 7

/** Teaching demos, graphs and tests. */
const DEMO_WORDS = /\b(tests?|testing|debug\w*|unit test|benchmark|tutorials?|examples?|exercise|homework|lesson|template|comparison|compar\w+|versus|vs|diagram|plot\w*|graph|graphing|histogram|calculator|visuali[sz]ation of|visuali[sz]er for|demonstrat\w+|exact|euclidean|intersection|bounding box|derivatives?|filtering|antialias\w*|sampling|quantiz\w+|hash|prng|split[- ]screen|side[- ]by[- ]side|distance field visual\w*|isolines?|contour lines?|numbers? (are )?display\w*|font|digits)\b/gi
/** Words the descriptions use for finished, striking pictures. */
const SHOWPIECE_WORDS = /\b(glow\w*|neon|iridescent|holographic|metallic|chrome|glass\w*|crystal\w*|refract\w*|reflect\w*|cinematic|atmospheric|ethereal|volumetric|nebula|galaxy|cosmic|aurora|lava|ocean|clouds?|sunset|city|cyberpunk|synthwave|retro|isometric|voxel|futuristic|liquid|molten|fluid|silk\w*|smoke|flames?|fire|particles|tunnel|kaleidoscop\w*|organic|swirling|flowing|luminous|vibrant|landscape|mountain\w*|forest|spaceship|robot|creature|jewel\w*|gold\w*|marble|bloom)\b/gi
/** In a title or tag these mean a math lesson. In a description they are normal. */
const LESSON_LABELS = /\b(distance\w*|2d ?sdf|bezier|intersect\w*|basic|simple|study|practice|learning|raycast\w*|dda|curvature|quaternions?|projection|bilinear|grid \(box)\b/gi
/** Paid shaders removed after looking at them: plain, technical, or showing logos, characters or real people. */
const REJECTED_FILE = path.join(import.meta.dirname, 'shader-library/rejectedByEye.json')
/** Paid shaders kept after looking at them, though their words or few likes would have dropped them. */
const APPROVED_FILE = path.join(import.meta.dirname, 'shader-library/approvedByEye.json')
/** The license in the code only covers a function borrowed from someone else, or none could be found. */
const BORROWED_LICENSES_FILE = path.join(import.meta.dirname, 'shader-library/borrowedLicenses.json')
/** Never wanted, however popular. "Fractal noise" only means clouds or smoke, so it may stay. */
const FRACTAL_WORDS = /fractal(?!\w*[ -](noise|brownian|clouds?))|mandel\w*|\bjulia\b|sierpi\w*|menger|apol{1,2}on?ian|kleinian|k?ifs\b|kali ?set|\bkoch\b|hilbert|l-system|buddhabrot|burning ship|newton[- ]raphson|recursive(ly)? (sub|geometr|pattern|structure)\w*/i
const MATH_WORDS = /\bmath\w*|equations?\b|formula|theorem|\b(co)?sine\b|trigonometr\w*|complex (number|plane|function)\w*|hyperbolic|poincar\w*|m(o|ö|oe)bius|quaternion\w*|\bconic\w*|penrose|tesseract|hypercube|\b4d\b|cellular automat\w*|game of life|geodesic|tessellat\w*|polyhedr\w*|polytope|spherical harmonic\w*|fourier|\bfft\b|algorithm\w*|coordinate (system|grid|ax[ei]s)|number line|vector field|attractor|lissajous|spirograph|topolog\w*|\bplot\w*|\bgraph(s|ing|ed)?\b|diagram\w*|visuali[sz]ation of|demonstrat\w*|side[- ]by[- ]side|split[- ]screen|compar(es|ing|ison)|debug\w*|technical/i
/** Only in a title: names people give to technique studies. */
const TECHNIQUE_TITLES = /\b([cfs]?noise|perlin|simplex|worley|wavelet|voronoi\w*|truchet\w*|tiling|tiles|checker\w*|fbm|sdfs?|triangulat\w*|subdivi\w*|gyroid|moire|interference|superposition\w*|lattice|parametric|points?|vertex|vertices|normals?|normal map|matri(x|ces)|reprojection|temporal|tonescale|tonemap\w*|taa|aa|shadows?|deferred|local shading|light fields|2d|sampl\w*|raymarch\w*|ray ?trac\w*|path ?trac\w*|attempt|experiments?|layout|polygons?|spheres? from|inversions?|atan\d?|copy|gi|algo\w*|cub(e|oid)s? to|torus(es)?|\d+ ?(ch|chars))\b/i
const NOT_COMMERCIAL_WORDS = /non[- ]?commercial|by-nc|all rights reserved/i

type Measurements = { visibleShare: number; renderSeconds: number; bytesPerImage: number; parentId: string }

// ===== HELPER FUNCTIONS =====

function readIds(file: string) {
  return JSON.parse(readFileSync(file, 'utf8')) as string[]
}

async function readMeasurements() {
  const measurements = new Map<string, Measurements>()
  const files = readdirSync(DEFAULT_DATA_DIR, { recursive: true, encoding: 'utf8' }).filter((name) => path.basename(name) === 'metadata.parquet')
  for (const name of files) {
    for (const row of await readParquetRows(path.join(DEFAULT_DATA_DIR, name))) {
      const { render, shader_id: id } = row.meta
      const parentId = row.meta.parent_id ?? ''
      const images = render?.grid ?? []
      if (!id || render?.status !== 'ok' || images.length === 0) continue
      const visible = images.reduce((sum, image) => sum + (image.nonblack_frac ?? 0), 0) / images.length
      measurements.set(id, { visibleShare: visible, renderSeconds: render.render_seconds ?? 0, bytesPerImage: row.byteLength / images.length, parentId })
    }
  }
  return measurements
}

/** Shaders whose own code says something stricter than their license label. */
async function findRestrictedCode() {
  const restricted = new Set<string>()
  for await (const line of createInterface({ input: createReadStream(CODE_FILE) })) {
    if (!NOT_COMMERCIAL_WORDS.test(line)) continue
    const shader = JSON.parse(line) as FullShader
    if (shader.passes.some((pass) => NOT_COMMERCIAL_WORDS.test(pass.code))) restricted.add(shader.id)
  }
  return restricted
}

function differentWords(text: string, words: RegExp) {
  return new Set(text.match(words)?.map((word) => word.toLowerCase())).size
}

function looksUsable(entry: ShaderIndexEntry, measured: Measurements | undefined) {
  const runsAlone = entry.compiles === true && !entry.isIncomplete && entry.externalInputs.every((type) => type === 'texture')
  if (!runsAlone || !measured) return false
  if (measured.visibleShare < SMALLEST_VISIBLE_SHARE || measured.renderSeconds > SLOWEST_RENDER_SECONDS) return false
  return measured.bytesPerImage > PLAINEST_BYTES_PER_IMAGE && measured.bytesPerImage < NOISIEST_BYTES_PER_IMAGE
}

/** Fractals, math pieces, and anything labelled as a test or lesson. */
function isMathOrFractal(entry: ShaderIndexEntry) {
  const label = [entry.title, entry.tags.join(' ')].join('\n')
  const everything = [label, entry.description, entry.captions.detailed, entry.captions.instruction].join('\n')
  const isLesson = differentWords(label, DEMO_WORDS) + differentWords(label, LESSON_LABELS) > 0
  return isLesson || TECHNIQUE_TITLES.test(entry.title) || FRACTAL_WORDS.test(everything) || MATH_WORDS.test([label, entry.captions.detailed].join('\n'))
}

/** Likes count most, then what the description says, then how detailed the pictures are. */
function scoreOf(entry: ShaderIndexEntry, measured: Measurements) {
  const label = [entry.title, entry.tags.join(' '), entry.description].join('\n')
  const popularity = Math.log2(1 + entry.likes)
  const showpiece = Math.min(5, differentWords(entry.captions.detailed, SHOWPIECE_WORDS)) * 0.8
  const demo = Math.min(3, differentWords(label, DEMO_WORDS) + differentWords(label, LESSON_LABELS) + differentWords(entry.captions.detailed, DEMO_WORDS)) * 2
  const detail = Math.min(1.5, Math.log2(measured.bytesPerImage / PLAINEST_BYTES_PER_IMAGE) / 2)
  return popularity + showpiece + detail - demo
}

// ===== MAIN FUNCTION =====

async function main() {
  // 1. Read what is known about every shader.
  const [entries, measurements, restrictedCode] = await Promise.all([readIndex(INDEX_FILE), readMeasurements(), findRestrictedCode()])
  const byId = new Map(entries.map((entry) => [entry.id, entry]))
  const rejected = new Set([...readIds(REJECTED_FILE), ...readIds(BORROWED_LICENSES_FILE)])
  const approved = new Set(readIds(APPROVED_FILE))

  // 2. A copy of a non-commercial shader cannot be sold, whatever its own label says.
  function canBeSold(entry: ShaderIndexEntry) {
    if (rejected.has(entry.id)) return false
    if (!allowsCommercialUse(entry.license) || restrictedCode.has(entry.id)) return false
    const parentId = measurements.get(entry.id)?.parentId
    if (!parentId) return true
    const parent = byId.get(parentId)
    return parent !== undefined && allowsCommercialUse(parent.license)
  }

  // 3. Score and split.
  const tiers: ShaderTiers = { paid: [], free: [] }
  const drawable = entries.filter((entry) => measurements.has(entry.id) && (approved.has(entry.id) || looksUsable(entry, measurements.get(entry.id))))
  const usable = drawable.filter((entry) => approved.has(entry.id) || !isMathOrFractal(entry))
  let copies = 0
  for (const entry of usable) {
    const score = Math.round(scoreOf(entry, measurements.get(entry.id)!) * 100) / 100
    const isSellable = canBeSold(entry)
    if (allowsCommercialUse(entry.license) && !isSellable) copies++
    // Free needs a clear license too; unclear ones are left out.
    // A shader's license does not cover the stock photos it shows, so paid ones may use none.
    const usesPictures = entry.externalInputs.length > 0
    if (isSellable && !usesPictures && (approved.has(entry.id) || score >= PAID_MINIMUM_SCORE)) tiers.paid.push({ id: entry.id, score })
    else if (!isSellable && entry.license.startsWith('CC-BY-NC-SA') && score >= FREE_MINIMUM_SCORE) tiers.free.push({ id: entry.id, score })
  }
  tiers.paid.sort((a, b) => b.score - a.score)
  tiers.free.sort((a, b) => b.score - a.score)

  // 4. Save and report.
  writeFileSync(TIERS_FILE, JSON.stringify(tiers))
  console.log(`${entries.length} shaders, ${measurements.size} measured, ${drawable.length} usable, ${drawable.length - usable.length} of them math or fractals and left out`)
  console.log(`${copies} labelled as sellable were left out, because of their code, the shader they copy, or how they look`)
  console.log(`Paid: ${tiers.paid.length}. Free: ${tiers.free.length}`)
}

await main()
