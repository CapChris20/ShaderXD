// Stands in for curatorApi.ts in the hosted build, where there is no server.
// Flow: load cards → search in the browser → fetch code in blocks → picks stay in this browser.

import { licenseFamily } from '../../../scripts/shader-library/licenses.ts'
import type { FullShader, ShaderIndexEntry } from '../../../scripts/shader-library/types.ts'
import { findShaders } from '../shaderSearch.ts'
import type { SearchableShader } from '../shaderSearch.ts'
import type { Counts, Decision, Filters, LicenseFamily, SearchPage, Tier } from './curatorApi.ts'

export type * from './curatorApi.ts'

// ===== NAMED CONSTANTS =====

export const PAGE_SIZE = 60
export const IS_HOSTED = true
/** hosted.html says which of the two curators this is. */
const TIER = document.documentElement.dataset.tier as Tier
export const CURATOR_NAME = TIER === 'paid' ? 'Paid shaders' : 'Free shaders'
/** Free shaders all share one license, so there is nothing to choose. */
export const LICENSE_CHOICES: LicenseFamily[] = TIER === 'paid' ? ['MIT', 'CC0', 'CC BY', 'Other'] : []
const PICKS_KEY = TIER === 'paid' ? 'shaderxd-picks-paid' : 'shaderxd-picks'
const BLOCKS_IN_MEMORY = 60

/** Written by scripts/build-hosted-curator.ts. */
export type HostedCard = Pick<ShaderIndexEntry, 'id' | 'title' | 'author' | 'license' | 'likes' | 'passType' | 'externalInputs' | 'tags'> & { caption: string; tier: Tier }
export type HostedManifest = { cardFiles: string[]; shadersPerBlock: number }
type HostedShader = SearchableShader & { card: HostedCard }

const blocks = new Map<string, Promise<FullShader[]>>()
const positions = new Map<string, number>()
let shadersPerBlock = 1
let shownIds = new Set<string>()
let library: Promise<HostedShader[]> | null = null
const decisions = readPicks()

// ===== HELPER FUNCTIONS =====

async function readFile<T>(path: string): Promise<T> {
  const response = await fetch(path)
  if (!response.ok) throw new Error(`${path} did not load (${response.status})`)
  return (await response.json()) as T
}

function readPicks() {
  try {
    return new Map<string, Decision>(JSON.parse(localStorage.getItem(PICKS_KEY) ?? '[]'))
  } catch {
    return new Map<string, Decision>()
  }
}

function savePicks() {
  try {
    localStorage.setItem(PICKS_KEY, JSON.stringify([...decisions]))
  } catch {
    throw new Error('This browser does not allow saving, so copy your picks before you leave')
  }
}

function toSearchable(card: HostedCard): HostedShader {
  const text = [card.title, card.author, card.tags.join(' '), card.caption, card.id].join('\n').toLowerCase()
  const entry = { ...card, isIncomplete: false } as unknown as ShaderIndexEntry
  return { card, entry, family: licenseFamily(card.license), text }
}

async function loadLibrary() {
  const manifest = await readFile<HostedManifest>('library/manifest.json')
  shadersPerBlock = manifest.shadersPerBlock
  const files = await Promise.all(manifest.cardFiles.map((file) => readFile<HostedCard[]>(`library/${file}`)))
  const shaders = files.flat().map(toSearchable)
  shaders.forEach((shader, index) => positions.set(shader.card.id, index))
  // Positions cover every card in the files, but only this curator's shaders are shown.
  const shown = shaders.filter(({ card }) => card.tier === TIER)
  shownIds = new Set(shown.map(({ card }) => card.id))
  return shown
}

function getLibrary() {
  // A failed load is forgotten, so "Try again" really tries again.
  library ??= loadLibrary().catch((error: Error) => {
    library = null
    throw error
  })
  return library
}

function idsWith(wanted: Decision) {
  return [...decisions].filter(([id, decision]) => decision === wanted && shownIds.has(id)).map(([id]) => id)
}

function countAll(): Counts {
  return { total: shownIds.size, kept: idsWith('keep').length, rejected: idsWith('reject').length }
}

// ===== MAIN FUNCTIONS =====

export const textureUrl = (fileName: string) => `textures/${encodeURIComponent(fileName)}`

export async function searchShaders(filters: Filters, offset: number, signal: AbortSignal): Promise<SearchPage> {
  const shaders = await getLibrary()
  signal.throwIfAborted()
  const matches = findShaders(shaders, filters, decisions) as HostedShader[]
  const items = matches.slice(offset, offset + PAGE_SIZE).map(({ card }) => ({
    ...card,
    isIncomplete: false,
    hasImage: false,
    decision: decisions.get(card.id) ?? null,
  }))
  return { matching: matches.length, items, counts: countAll() }
}

export async function getShader(id: string) {
  await getLibrary()
  const position = positions.get(id) ?? -1
  const file = `library/code-${String(Math.floor(position / shadersPerBlock)).padStart(2, '0')}.json`
  if (!blocks.has(file)) {
    const block = readFile<FullShader[]>(file)
    block.catch(() => blocks.delete(file))
    blocks.set(file, block)
    if (blocks.size > BLOCKS_IN_MEMORY) blocks.delete(blocks.keys().next().value!)
  }
  const shader = (await blocks.get(file)!).find((item) => item.id === id)
  if (!shader) throw new Error('This shader is not in the library')
  return shader
}

export async function saveDecision(ids: string[], decision: Decision | null) {
  for (const id of ids) {
    if (decision === null) decisions.delete(id)
    else decisions.set(id, decision)
  }
  savePicks()
  return { counts: countAll() }
}

export async function keepMatching(filters: Filters) {
  // Shaders already rejected by hand stay rejected.
  const matches = findShaders(await getLibrary(), filters, decisions)
  const added = matches.map(({ entry }) => entry.id).filter((id) => !decisions.has(id))
  const { counts } = await saveDecision(added, 'keep')
  return { added, counts }
}

/** Same shape as selected-shaders.json, so the PostgreSQL export can read it. */
export function picksAsJson() {
  return JSON.stringify({ selected: idsWith('keep'), rejected: idsWith('reject') }, null, 2)
}
