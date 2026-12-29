// Filters the in-memory index. Used by: the curator server.

import { licenseFamily } from '../../scripts/shader-library/licenses.ts'
import type { LicenseFamily } from '../../scripts/shader-library/licenses.ts'
import type { Decision } from '../../scripts/shader-library/selectedFile.ts'
import type { PassType, ShaderIndexEntry } from '../../scripts/shader-library/types.ts'

export type StatusFilter = 'all' | 'undecided' | 'keep' | 'reject'

export type Filters = {
  query: string
  licenses: LicenseFamily[]
  passTypes: PassType[]
  /** Only shaders the preview can run in full: all code present, no music, webcam, video, … */
  runsHere: boolean
  status: StatusFilter
}

export type SearchableShader = { entry: ShaderIndexEntry; family: LicenseFamily; text: string }

/** Image textures are fine: the downloader fetches Shadertoy's stock set. */
function canRunFully(entry: ShaderIndexEntry) {
  return !entry.isIncomplete && entry.externalInputs.every((type) => type === 'texture')
}

export function prepareForSearch(entry: ShaderIndexEntry): SearchableShader {
  const { captions } = entry
  const parts = [entry.title, entry.author, entry.tags.join(' '), entry.description, captions.detailed, captions.instruction, captions.factory, entry.id]
  return { entry, family: licenseFamily(entry.license), text: parts.join('\n').toLowerCase() }
}

/** Every word must appear somewhere in the title, author, tags, description or captions. */
export function findShaders(shaders: SearchableShader[], filters: Filters, decisions: Map<string, Decision>) {
  const words = filters.query.toLowerCase().split(/\s+/).filter(Boolean)
  return shaders.filter(({ entry, family, text }) => {
    if (filters.licenses.length > 0 && !filters.licenses.includes(family)) return false
    if (filters.passTypes.length > 0 && !filters.passTypes.includes(entry.passType)) return false
    if (filters.runsHere && !canRunFully(entry)) return false
    if (filters.status !== 'all' && (decisions.get(entry.id) ?? 'undecided') !== filters.status) return false
    return words.every((word) => text.includes(word))
  })
}
