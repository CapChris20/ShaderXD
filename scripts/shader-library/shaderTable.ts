// Creates the shaders table and upserts rows into it.
// Used by: export-selected-to-pg.ts.

import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { Client } from 'pg'
import { allowsCommercialUse } from './licenses.ts'
import { PROJECT_ROOT } from './projectPaths.ts'
import { externalInputsOf } from './readSample.ts'
import type { FullShader } from './types.ts'

// ===== NAMED CONSTANTS =====

const MIGRATION_FILE = path.join(PROJECT_ROOT, 'db/migrations/001_create_shaders.sql')

const COLUMNS = {
  shader_id: 'text',
  source: 'text',
  source_url: 'text',
  title: 'text',
  author_username: 'text',
  author_url: 'text',
  description: 'text',
  tags: 'text[]',
  license: 'text',
  license_source: 'text',
  allows_commercial_use: 'boolean',
  is_multipass: 'boolean',
  has_external_inputs: 'boolean',
  glsl_code: 'text',
  renderpasses: 'jsonb',
  captions: 'jsonb',
  thumbnail_path: 'text',
  likes_count: 'integer',
  views_count: 'integer',
}
type ColumnName = keyof typeof COLUMNS
export type ShaderRow = Record<ColumnName, unknown>

/** Never replace a known value with an empty one. */
const KEEP_WHEN_MISSING: ColumnName[] = ['author_username', 'author_url', 'thumbnail_path']

// ===== HELPER FUNCTIONS =====

/** PostgreSQL refuses NUL characters and broken emoji halves, and old shaders have both. */
function cleanForPostgres(_key: string, value: unknown) {
  return typeof value === 'string' ? value.replaceAll('\0', '').toWellFormed() : value
}

function updateClause(column: ColumnName) {
  const value = KEEP_WHEN_MISSING.includes(column) ? `COALESCE(EXCLUDED.${column}, shaders.${column})` : `EXCLUDED.${column}`
  return `${column} = ${value}`
}

// ===== MAIN FUNCTIONS =====

export function toShaderRow(shader: FullShader, thumbnailPath: string | null): ShaderRow {
  return {
    shader_id: shader.id,
    source: 'shadertoy',
    source_url: shader.sourceUrl,
    title: shader.title,
    author_username: shader.author || null,
    author_url: shader.author ? `https://www.shadertoy.com/user/${encodeURIComponent(shader.author.toWellFormed())}` : null,
    description: shader.description,
    tags: shader.tags,
    license: shader.license,
    license_source: shader.licenseSource,
    allows_commercial_use: allowsCommercialUse(shader.license),
    is_multipass: shader.passes.some((pass) => !['image', 'common'].includes(pass.type)),
    has_external_inputs: externalInputsOf(shader.passes).length > 0,
    glsl_code: shader.passes.find((pass) => pass.type === 'image')?.code ?? '',
    renderpasses: shader.passes,
    captions: shader.captions,
    thumbnail_path: thumbnailPath,
    likes_count: shader.likes,
    views_count: shader.views,
  }
}

/** Creates the table when needed, and explains itself when a different one exists. */
export async function prepareShaderTable(client: Client) {
  const existing = await client.query<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'shaders'`,
  )
  const names = existing.rows.map((row) => row.column_name)
  const missing = names.length === 0 ? [] : [...Object.keys(COLUMNS), 'updated_at'].filter((column) => !names.includes(column))
  if (missing.length > 0) {
    throw new Error(`Your shaders table already exists but lacks: ${missing.join(', ')}. Nothing was changed. Add them (see db/migrations/001_create_shaders.sql) and run again.`)
  }
  await client.query(readFileSync(MIGRATION_FILE, 'utf8'))
}

export async function upsertShaders(client: Client, rows: ShaderRow[]) {
  const names = Object.keys(COLUMNS) as ColumnName[]
  const typedColumns = names.map((name) => `${name} ${COLUMNS[name]}`).join(', ')
  const updates = names.filter((name) => name !== 'shader_id').map(updateClause)
  const result = await client.query<{ inserted: boolean }>(
    `INSERT INTO shaders (${names.join(', ')})
     SELECT ${names.join(', ')} FROM jsonb_to_recordset($1::jsonb) AS incoming (${typedColumns})
     ON CONFLICT (shader_id) DO UPDATE SET ${updates.join(', ')}, updated_at = now()
     RETURNING (xmax = 0) AS inserted`,
    [JSON.stringify(rows, cleanForPostgres)],
  )
  const inserted = result.rows.filter((row) => row.inserted).length
  return { inserted, updated: result.rows.length - inserted }
}
