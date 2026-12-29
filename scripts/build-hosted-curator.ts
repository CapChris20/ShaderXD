// Builds a version of the curator that needs no server, in data/hosted-curator.
// Flow: pick popular shaders that run fully → write card and code files → build the page.
// Usage: node scripts/build-hosted-curator.ts [--count 10000]

import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { build } from 'vite'
import type { HostedCard, HostedManifest } from '../tools/shader-curator/src/hostedApi.ts'
import { loadFullShader, readIndex } from './shader-library/indexFile.ts'
import { CODE_FILE, INDEX_FILE, PROJECT_ROOT, TEXTURE_DIR } from './shader-library/projectPaths.ts'
import type { ShaderIndexEntry } from './shader-library/types.ts'

// ===== NAMED CONSTANTS =====

const OUTPUT_DIR = path.join(PROJECT_ROOT, 'data/hosted-curator')
const APP_DIR = path.join(PROJECT_ROOT, 'tools/shader-curator')
const SHADERS_PER_BLOCK = 100
const CARDS_PER_FILE = 5000
const CAPTION_LENGTH = 400

// ===== HELPER FUNCTIONS =====

function runsFully(entry: ShaderIndexEntry) {
  return entry.compiles === true && !entry.isIncomplete && entry.externalInputs.every((type) => type === 'texture')
}

function toCard(entry: ShaderIndexEntry): HostedCard {
  const { id, title, author, license, likes, passType, externalInputs, tags, captions } = entry
  const caption = (captions.detailed || captions.instruction || entry.description).slice(0, CAPTION_LENGTH)
  return { id, title, author, license, likes, passType, externalInputs, tags, caption }
}

/** One record per line keeps the files readable. */
function writeRecords(name: string, records: unknown[]) {
  writeFileSync(path.join(OUTPUT_DIR, 'library', name), `[\n${records.map((record) => JSON.stringify(record)).join(',\n')}\n]\n`)
}

function* inGroups<T>(list: T[], size: number) {
  for (let i = 0; i < list.length; i += size) yield list.slice(i, i + size)
}

// ===== MAIN FUNCTION =====

async function main() {
  // 1. Pick the most liked shaders that run without outside media.
  const { values } = parseArgs({ options: { count: { type: 'string', default: '10000' } } })
  const shaders = (await readIndex(INDEX_FILE)).filter(runsFully).sort((a, b) => b.likes - a.likes).slice(0, Number(values.count))

  // 2. Write cards for searching and code in blocks.
  rmSync(OUTPUT_DIR, { recursive: true, force: true })
  mkdirSync(path.join(OUTPUT_DIR, 'library'), { recursive: true })
  const cardFiles: string[] = []
  for (const group of inGroups(shaders, CARDS_PER_FILE)) {
    cardFiles.push(`cards-${cardFiles.length}.json`)
    writeRecords(cardFiles.at(-1)!, group.map(toCard))
  }
  let blockNumber = 0
  for (const group of inGroups(shaders, SHADERS_PER_BLOCK)) {
    writeRecords(`code-${String(blockNumber++).padStart(2, '0')}.json`, group.map((entry) => loadFullShader(entry, CODE_FILE)))
  }
  const manifest: HostedManifest = { cardFiles, shadersPerBlock: SHADERS_PER_BLOCK }
  writeFileSync(path.join(OUTPUT_DIR, 'library/manifest.json'), JSON.stringify(manifest))
  cpSync(TEXTURE_DIR, path.join(OUTPUT_DIR, 'textures'), { recursive: true })

  // 3. Build the page as one file: script and styles inside index.html.
  const result = await build({ configFile: path.join(APP_DIR, 'vite.config.ts'), root: APP_DIR, mode: 'hosted', logLevel: 'warn', build: { write: false, assetsInlineLimit: 0 } })
  const files = 'output' in result ? result.output : []
  const script = files.find((file) => file.type === 'chunk')
  const styles = files.find((file) => file.type === 'asset' && file.fileName.endsWith('.css'))
  if (script?.type !== 'chunk' || styles?.type !== 'asset') throw new Error('The page build gave no script or styles')
  const page = readFileSync(path.join(APP_DIR, 'hosted.html'), 'utf8')
    .replace('<!-- styles -->', () => `<style>${styles.source}</style>`)
    .replace('<!-- script -->', () => `<script type="module">${script.code.replaceAll('</script', '<\\/script')}</script>`)
  writeFileSync(path.join(OUTPUT_DIR, 'index.html'), page)
  console.log(`${shaders.length} shaders in ${blockNumber} code files, written to ${OUTPUT_DIR}`)
}

await main()
