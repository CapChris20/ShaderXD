// Builds the two curators that need no server: data/hosted-paid and data/hosted-free.
// Flow: read the ranking from rank-shaders.ts → write card and code files → build the page.
// Usage: npm run shaders:rank, then npm run curator:hosted

import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { build } from 'vite'
import type { Tier } from '../tools/shader-curator/src/curatorApi.ts'
import type { HostedCard, HostedManifest } from '../tools/shader-curator/src/hostedApi.ts'
import { loadFullShader, readIndex } from './shader-library/indexFile.ts'
import { CODE_FILE, INDEX_FILE, PROJECT_ROOT, TEXTURE_DIR, TIERS_FILE } from './shader-library/projectPaths.ts'
import type { ShaderTiers } from './shader-library/tiers.ts'
import type { ShaderIndexEntry } from './shader-library/types.ts'

// ===== NAMED CONSTANTS =====

const CURATORS = {
  paid: { title: 'ShaderXD paid curator', kind: 'sellable' },
  free: { title: 'ShaderXD free curator', kind: 'non-commercial' },
}
const APP_DIR = path.join(PROJECT_ROOT, 'tools/shader-curator')
const SHADERS_PER_BLOCK = 150
const CARDS_PER_FILE = 5000
const CAPTION_LENGTH = 400

// ===== HELPER FUNCTIONS =====

function toCard(entry: ShaderIndexEntry, tier: Tier, block: number): HostedCard {
  const { id, title, author, license, likes, passType, externalInputs, tags, captions } = entry
  const caption = (captions.detailed || captions.instruction || entry.description).slice(0, CAPTION_LENGTH)
  return { id, title, author, license, likes, passType, externalInputs, tags, caption, tier, block }
}

/** One record per line keeps the files readable. */
function writeRecords(folder: string, name: string, records: unknown[]) {
  writeFileSync(path.join(folder, 'library', name), `[\n${records.map((record) => JSON.stringify(record)).join(',\n')}\n]\n`)
}

function* inGroups<T>(list: T[], size: number) {
  for (let i = 0; i < list.length; i += size) yield list.slice(i, i + size)
}

/** Builds the page with a hole for each curator's own title. */
async function buildPage() {
  const result = await build({ configFile: path.join(APP_DIR, 'vite.config.ts'), root: APP_DIR, mode: 'hosted', logLevel: 'warn', build: { write: false, assetsInlineLimit: 0 } })
  const files = 'output' in result ? result.output : []
  const script = files.find((file) => file.type === 'chunk')
  const styles = files.find((file) => file.type === 'asset' && file.fileName.endsWith('.css'))
  if (script?.type !== 'chunk' || styles?.type !== 'asset') throw new Error('The page build gave no script or styles')
  return readFileSync(path.join(APP_DIR, 'hosted.html'), 'utf8')
    .replace('<!-- styles -->', () => `<style>${styles.source}</style>`)
    .replace('<!-- script -->', () => `<script type="module">${script.code.replaceAll('</script', '<\\/script')}</script>`)
}

function writeCurator(tier: Tier, shaders: ShaderIndexEntry[], page: string) {
  // 1. Start from an empty folder.
  const folder = path.join(PROJECT_ROOT, `data/hosted-${tier}`)
  rmSync(folder, { recursive: true, force: true })
  mkdirSync(path.join(folder, 'library'), { recursive: true })

  // 2. Write cards for searching and code in blocks.
  const cardFiles: string[] = []
  const cards = shaders.map((entry, index) => toCard(entry, tier, Math.floor(index / SHADERS_PER_BLOCK)))
  for (const group of inGroups(cards, CARDS_PER_FILE)) {
    cardFiles.push(`cards-${cardFiles.length}.json`)
    writeRecords(folder, cardFiles.at(-1)!, group)
  }
  let blockNumber = 0
  for (const group of inGroups(shaders, SHADERS_PER_BLOCK)) {
    writeRecords(folder, `code-${String(blockNumber++).padStart(2, '0')}.json`, group.map((entry) => loadFullShader(entry, CODE_FILE)))
  }
  const manifest: HostedManifest = { cardFiles }
  writeFileSync(path.join(folder, 'library/manifest.json'), JSON.stringify(manifest))

  // 3. Paid shaders use no stock textures, so only the free curator needs them.
  if (tier === 'free') cpSync(TEXTURE_DIR, path.join(folder, 'textures'), { recursive: true })
  const { title, kind } = CURATORS[tier]
  writeFileSync(path.join(folder, 'index.html'), page.replace('%TIER%', tier).replace('%TITLE%', title).replace('%KIND%', kind))
  console.log(`${title}: ${shaders.length} shaders in ${blockNumber} code files, written to ${folder}`)
}

// ===== MAIN FUNCTION =====

async function main() {
  if (!existsSync(TIERS_FILE)) throw new Error('No ranking yet. Run: npm run shaders:rank')
  const tiers = JSON.parse(readFileSync(TIERS_FILE, 'utf8')) as ShaderTiers
  const byId = new Map((await readIndex(INDEX_FILE)).map((entry) => [entry.id, entry]))
  const page = await buildPage()
  for (const tier of ['paid', 'free'] as const) writeCurator(tier, tiers[tier].map(({ id }) => byId.get(id)!), page)
}

await main()
