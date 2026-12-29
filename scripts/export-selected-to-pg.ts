// Upserts every kept shader into the PostgreSQL `shaders` table.
// Flow: read selection → match with the index → load code in batches → upsert in one transaction.
// Safe to run again: existing rows are updated, never duplicated.

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import pg from 'pg'
import { loadFullShader, readIndex } from './shader-library/indexFile.ts'
import { allowsCommercialUse } from './shader-library/licenses.ts'
import { CODE_FILE, INDEX_FILE, loadEnvironment, PROJECT_ROOT, SELECTED_FILE } from './shader-library/projectPaths.ts'
import { readStoredFile } from './shader-library/sampleFiles.ts'
import { readSelected } from './shader-library/selectedFile.ts'
import { prepareShaderTable, toShaderRow, upsertShaders } from './shader-library/shaderTable.ts'
import type { ShaderIndexEntry } from './shader-library/types.ts'

// ===== NAMED CONSTANTS =====

const BATCH_SIZE = 200
const THUMBNAIL_DIR = 'data/thumbnails'

// ===== HELPER FUNCTIONS =====

/** Images inside an archive are copied out, so the table stores a normal file path. */
function saveThumbnail(entry: ShaderIndexEntry) {
  if (!entry.thumbnailPath) return null
  if (!entry.thumbnailBytes) return entry.thumbnailPath
  // Ids can differ only by case, so a short hash keeps the names apart on macOS and Windows.
  const hash = createHash('sha256').update(entry.id).digest('hex').slice(0, 6)
  const relative = `${THUMBNAIL_DIR}/${entry.id}-${hash}.png`
  const file = path.join(PROJECT_ROOT, entry.thumbnailPath.split('#')[0])
  writeFileSync(path.join(PROJECT_ROOT, relative), readStoredFile({ file, ...entry.thumbnailBytes }))
  return relative
}

// ===== MAIN FUNCTION =====

async function main() {
  // 1. Check that everything needed is there.
  loadEnvironment()
  const { values } = parseArgs({ options: { 'commercial-only': { type: 'boolean', default: false } } })
  if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL in .env (see .env.example)')
  if (!existsSync(INDEX_FILE)) throw new Error('No shader index. Run: npm run shaders:index')
  const { selected } = readSelected(SELECTED_FILE)
  if (selected.length === 0) throw new Error('Nothing is kept yet. Run: npm run curator')

  // 2. Match the kept ids with the index.
  const kept = new Set(selected)
  const found = (await readIndex(INDEX_FILE)).filter((entry) => kept.has(entry.id))
  const complete = found.filter((entry) => !entry.isIncomplete)
  const entries = values['commercial-only'] ? complete.filter((entry) => allowsCommercialUse(entry.license)) : complete
  mkdirSync(path.join(PROJECT_ROOT, THUMBNAIL_DIR), { recursive: true })

  // 3. Upsert in batches, all or nothing.
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL })
  await client.connect()
  const totals = { inserted: 0, updated: 0 }
  try {
    await client.query('BEGIN')
    await prepareShaderTable(client)
    for (let start = 0; start < entries.length; start += BATCH_SIZE) {
      const batch = entries.slice(start, start + BATCH_SIZE)
      const rows = batch.map((entry) => toShaderRow(loadFullShader(entry, CODE_FILE), saveThumbnail(entry)))
      const { inserted, updated } = await upsertShaders(client, rows)
      totals.inserted += inserted
      totals.updated += updated
    }
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    throw error
  } finally {
    await client.end()
  }

  // 4. Report, including what was left out and what cannot be sold.
  const nonCommercial = entries.filter((entry) => !allowsCommercialUse(entry.license)).length
  console.log(`${totals.inserted} added, ${totals.updated} updated in the shaders table`)
  if (found.length < kept.size) console.warn(`${kept.size - found.length} kept ids are not in the index and were skipped`)
  if (complete.length < found.length) console.warn(`${found.length - complete.length} left out because the dataset lacks the code of some passes`)
  if (entries.length < complete.length) console.log(`${complete.length - entries.length} left out by --commercial-only`)
  if (nonCommercial > 0) console.warn(`${nonCommercial} do not clearly allow commercial use (allows_commercial_use = false)`)
}

await main().catch((error: Error) => {
  console.error(error.message || error)
  process.exitCode = 1
})
