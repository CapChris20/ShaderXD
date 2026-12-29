// Downloads the shadertoy subset of 3dcodeverse/3dcodeverse-2m from Hugging Face.
// Flow: list prefix folders → list each folder → download what is missing → stock textures.
// Default: metadata.parquet only (about 0.5 GB: all code, metadata and captions).
// --renders also fetches the .tar image archives (about 211 GB for every folder).
//
// Why not `hf download --include`? It lists the whole repository before filtering
// and gets rate limited. This only lists the shadertoy/ folders.

import { createWriteStream, existsSync, readdirSync } from 'node:fs'
import { mkdir, mkdtemp, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { DEFAULT_DATA_DIR, loadEnvironment, TEXTURE_DIR } from './shader-library/projectPaths.ts'
import { listTarFiles, readParquetRows, readStoredFile } from './shader-library/sampleFiles.ts'

// ===== NAMED CONSTANTS =====

const HUB = 'https://huggingface.co'
const DATASET = 'datasets/3dcodeverse/3dcodeverse-2m'
const PARALLEL_DOWNLOADS = 4
const MAX_ATTEMPTS = 8
const DEFAULT_WAIT_SECONDS = 5
const MAX_WAIT_SECONDS = 320
/** code.glsl, meta.json, captions.json, shader.json */
const FILES_PER_SAMPLE = 4
const MAX_SAMPLE_BYTES = 3_000_000
/** Holds the one texture (cb49…) that nearly every other sample leaves out. */
const KNOWN_GOOD_SAMPLE = 'scsGDs'
const RETRY_STATUSES = [408, 429, 500, 502, 503, 504]

type HubFile = { type: string; path: string; size: number }

// ===== HELPER FUNCTIONS =====

async function fetchWithRetry(url: string, headers: Record<string, string> = {}): Promise<Response> {
  if (process.env.HF_TOKEN) headers = { ...headers, authorization: `Bearer ${process.env.HF_TOKEN}` }
  let lastProblem = ''
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const response = await fetch(url, { headers }).catch((error: Error) => error)
    if (response instanceof Response && response.ok) return response
    lastProblem = response instanceof Response ? `HTTP ${response.status}` : response.message
    const canRetry = !(response instanceof Response) || RETRY_STATUSES.includes(response.status)
    if (!canRetry) break
    const askedFor = response instanceof Response ? Number(response.headers.get('retry-after')) : 0
    const waitSeconds = Math.min(askedFor || DEFAULT_WAIT_SECONDS * attempt, MAX_WAIT_SECONDS)
    console.log(`  ${lastProblem}, waiting ${waitSeconds}s`)
    await sleep(waitSeconds * 1000)
  }
  throw new Error(`Could not fetch ${url}: ${lastProblem}`)
}

async function listFolder(folder: string): Promise<HubFile[]> {
  const response = await fetchWithRetry(`${HUB}/api/${DATASET}/tree/main/${folder}?limit=1000`)
  return (await response.json()) as HubFile[]
}

/**
 * 16 folder pairs differ only by case (Ms / ms). macOS and Windows disks would merge
 * them, so every folder gets a suffix marking its capitals: Ms → Ms-10, ms → ms-00.
 */
export function caseSafeFolder(prefix: string) {
  const capitals = [...prefix].map((letter) => (/[A-Z]/.test(letter) ? '1' : '0')).join('')
  return `${prefix}-${capitals}`
}

async function downloadFile(file: HubFile, target: string) {
  const alreadyThere = existsSync(target) && (await stat(target)).size === file.size
  if (alreadyThere) return false
  await mkdir(path.dirname(target), { recursive: true })
  const partial = `${target}.partial`
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetchWithRetry(`${HUB}/${DATASET}/resolve/main/${file.path}`)
      await pipeline(Readable.fromWeb(response.body as never), createWriteStream(partial))
      const received = (await stat(partial)).size
      if (received !== file.size) throw new Error(`got ${received} of ${file.size} bytes`)
      break
    } catch (error) {
      if (attempt >= 3) throw error
    }
  }
  await rename(partial, target)
  return true
}

type SampleRange = { tar: string; start: number; length: number }

/** For every stock texture, lists one archived sample per folder that says it contains it. */
async function findTextureSamples(dataDir: string) {
  const samples = new Map<string, SampleRange[]>()
  const files = readdirSync(dataDir, { recursive: true, encoding: 'utf8' }).filter((name) => path.basename(name) === 'metadata.parquet')
  for (const name of files) {
    for (const row of await readParquetRows(path.join(dataDir, name))) {
      const isKnownGood = row.meta.shader_id === KNOWN_GOOD_SAMPLE
      const isWorthTrying = row.byteLength <= MAX_SAMPLE_BYTES && row.meta.render?.status === 'ok'
      if (!isKnownGood && !isWorthTrying) continue
      // Many samples list textures that were never packed. Too few files gives them away.
      const bundled = new Set((row.meta.external_assets ?? []).map((asset) => asset.bundled).filter(Boolean))
      if (!isKnownGood && row.fileCount < FILES_PER_SAMPLE + (row.meta.renders?.length ?? 0) + bundled.size) continue
      for (const asset of row.meta.external_assets ?? []) {
        if (asset.ctype !== 'texture' || !asset.src || !asset.bundled) continue
        const texture = path.basename(asset.src)
        const known = samples.get(texture) ?? []
        const tar = `shadertoy/${row.shard.slice(0, 2)}/${row.shard}`
        const sample = { tar, start: row.byteStart, length: row.byteLength }
        if (isKnownGood) samples.set(texture, [sample, ...known])
        else if (known.at(-1)?.tar.slice(0, 12) !== tar.slice(0, 12)) samples.set(texture, [...known, sample])
      }
    }
  }
  return samples
}

/** Reads one sample out of a remote archive and saves every texture inside it. */
async function saveTexturesFrom({ tar, start, length }: SampleRange) {
  const response = await fetchWithRetry(`${HUB}/${DATASET}/resolve/main/${tar}`, { range: `bytes=${start}-${start + length - 1}` })
  if (response.status !== 206) throw new Error('the server ignored the byte range')
  const workDir = await mkdtemp(path.join(tmpdir(), 'shaderxd-'))
  try {
    const sample = path.join(workDir, 'sample.tar')
    await writeFile(sample, Buffer.from(await response.arrayBuffer()))
    for (const stored of listTarFiles(sample, 0, length)) {
      // Saved as renders/inputs/ch0_<texture name>
      const texture = /\/renders\/inputs\/ch\d_([\w.-]+)$/.exec(stored.name)?.[1]
      if (texture) await writeFile(path.join(TEXTURE_DIR, texture), readStoredFile(stored))
    }
  } finally {
    await rm(workDir, { recursive: true })
  }
}

/** Some samples list a texture that was never packed, so try the next one until it is there. */
async function downloadTexture(texture: string, samples: SampleRange[]) {
  for (const sample of samples) {
    if (existsSync(path.join(TEXTURE_DIR, texture))) return
    await saveTexturesFrom(sample)
  }
  if (!existsSync(path.join(TEXTURE_DIR, texture))) throw new Error(`Texture ${texture} was not in ${samples.length} samples`)
}

// ===== MAIN FUNCTION =====

async function main() {
  // 1. Read options.
  loadEnvironment()
  const { values } = parseArgs({
    options: {
      dir: { type: 'string', default: DEFAULT_DATA_DIR },
      prefix: { type: 'string' },
      renders: { type: 'boolean', default: false },
    },
  })
  const wantedPrefixes = values.prefix?.split(',').map((name) => name.trim())

  // 2. Find the two-character sample folders. The rest are training copies.
  const topLevel = await listFolder('shadertoy')
  const prefixes = topLevel
    .map((entry) => entry.path.split('/')[1])
    .filter((name) => name.length === 2 && (!wantedPrefixes || wantedPrefixes.includes(name)))
  if (prefixes.length === 0) throw new Error(`No folder matches --prefix ${values.prefix}`)
  console.log(`${prefixes.length} folders to check, saving to ${values.dir}`)

  // 3. Work through the folders, a few at a time.
  const queue = [...prefixes]
  const failures: string[] = []
  let finished = 0
  let bytes = 0
  async function worker() {
    for (let prefix = queue.shift(); prefix; prefix = queue.shift()) {
      try {
        const files = await listFolder(`shadertoy/${prefix}`)
        const wanted = files.filter((file) => file.path.endsWith('.parquet') || (values.renders && file.path.endsWith('.tar')))
        for (const file of wanted) {
          const target = path.join(values.dir, caseSafeFolder(prefix), path.basename(file.path))
          if (await downloadFile(file, target)) bytes += file.size
        }
      } catch (error) {
        failures.push(`${prefix}: ${(error as Error).message}`)
      }
      finished++
      if (finished % 10 === 0 || finished === prefixes.length) {
        console.log(`${finished}/${prefixes.length} folders, ${(bytes / 1e6).toFixed(0)} MB downloaded`)
      }
    }
  }
  await Promise.all(Array.from({ length: PARALLEL_DOWNLOADS }, worker))

  // 4. Fetch the few stock textures that thousands of shaders share.
  const textures = failures.length === 0 ? await findTextureSamples(values.dir) : new Map<string, SampleRange[]>()
  await mkdir(TEXTURE_DIR, { recursive: true })
  for (const [texture, samples] of textures) {
    await downloadTexture(texture, samples).catch((error: Error) => console.warn(`${error.message}. Shaders that use it will look different.`))
  }
  if (textures.size > 0) console.log(`${textures.size} stock textures checked`)

  // 5. Report. Finished files are skipped next time, so re-running resumes.
  if (failures.length > 0) {
    console.error(`${failures.length} downloads failed. Run the same command again to resume.\n${failures.join('\n')}`)
    process.exitCode = 1
    return
  }
  console.log('Done. Next: npm run shaders:index')
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) await main()
