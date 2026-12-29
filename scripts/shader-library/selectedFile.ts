// Reads and writes selected-shaders.json: which shaders were kept or rejected.
// Used by: the curator server and the PostgreSQL export.

import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'

export type Decision = 'keep' | 'reject'
export type SelectedShaders = { updatedAt: string; selected: string[]; rejected: string[] }

export function readSelected(file: string): SelectedShaders {
  if (!existsSync(file)) return { updatedAt: '', selected: [], rejected: [] }
  const saved = JSON.parse(readFileSync(file, 'utf8')) as Partial<SelectedShaders>
  if (!Array.isArray(saved.selected)) throw new Error(`${file} has no "selected" list. Fix or move it before continuing.`)
  return { updatedAt: saved.updatedAt ?? '', selected: saved.selected, rejected: saved.rejected ?? [] }
}

export function writeSelected(file: string, decisions: Map<string, Decision>) {
  const idsWith = (wanted: Decision) => [...decisions].filter(([, decision]) => decision === wanted).map(([id]) => id)
  const saved: SelectedShaders = { updatedAt: new Date().toISOString(), selected: idsWith('keep'), rejected: idsWith('reject') }
  // Write beside it, then swap, so a crash never leaves half a file.
  writeFileSync(`${file}.partial`, `${JSON.stringify(saved, null, 2)}\n`)
  renameSync(`${file}.partial`, file)
}
