// Where the shader library lives on disk, plus .env loading.
// Used by: every script here and the curator server.

import { existsSync } from 'node:fs'
import path from 'node:path'

export const PROJECT_ROOT = path.resolve(import.meta.dirname, '../..')
export const DEFAULT_DATA_DIR = path.join(PROJECT_ROOT, 'data/3dcodeverse/shadertoy')
export const INDEX_FILE = path.join(PROJECT_ROOT, 'shader-index.json')
/** Full code of every indexed shader, one per line. Rebuilt by the indexer. */
export const CODE_FILE = path.join(PROJECT_ROOT, 'data/shader-code.jsonl')
/** Shadertoy's stock image textures. A handful of files that thousands of shaders share. */
export const TEXTURE_DIR = path.join(PROJECT_ROOT, 'data/textures')
export const TIERS_FILE = path.join(PROJECT_ROOT, 'data/shader-tiers.json')
export const SELECTED_FILE = path.join(PROJECT_ROOT, 'selected-shaders.json')

/** Reads .env when there is one. Variables already set in the shell win. */
export function loadEnvironment() {
  const envFile = path.join(PROJECT_ROOT, '.env')
  if (existsSync(envFile)) process.loadEnvFile(envFile)
}
