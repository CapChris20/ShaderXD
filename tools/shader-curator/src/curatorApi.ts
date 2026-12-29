// Calls to the local curator server.

import type { LicenseFamily } from '../../../scripts/shader-library/licenses.ts'
import type { Decision } from '../../../scripts/shader-library/selectedFile.ts'
import type { FullShader, PassType } from '../../../scripts/shader-library/types.ts'
import type { StatusFilter } from '../shaderSearch.ts'

export type { Decision, FullShader, LicenseFamily, PassType, StatusFilter }

/** May it be sold, or only be given away? Each hosted curator shows one of the two. */
export type Tier = 'paid' | 'free'
export type Filters = {
  query: string
  licenses: LicenseFamily[]
  passTypes: PassType[]
  runsHere: boolean
  status: StatusFilter
}
export type Counts = { total: number; kept: number; rejected: number }
export type ShaderCardData = {
  id: string
  title: string
  author: string
  license: string
  caption: string
  likes: number
  passType: PassType
  externalInputs: string[]
  isIncomplete: boolean
  hasImage: boolean
  tier?: Tier
  decision: Decision | null
}
export type SearchPage = { matching: number; items: ShaderCardData[]; counts: Counts }

export const PAGE_SIZE = 60
/** True only in hostedApi.ts, which replaces this file in the hosted build. */
export const IS_HOSTED: boolean = false
export const CURATOR_NAME: string = 'Shader curator'
export const LICENSE_CHOICES: LicenseFamily[] = ['MIT', 'CC0', 'CC BY', 'CC BY-NC-SA', 'Other']

export const textureUrl = (fileName: string) => `/textures/${encodeURIComponent(fileName)}`

/** The local server already saves selected-shaders.json. */
export const picksAsJson = () => ''

async function readJson<T>(response: Response): Promise<T> {
  if (response.ok) return (await response.json()) as T
  throw new Error(`The curator server answered ${response.status}`)
}

function filterFields(filters: Filters) {
  return {
    query: filters.query,
    licenses: filters.licenses.join(','),
    passTypes: filters.passTypes.join(','),
    runsHere: String(filters.runsHere),
    status: filters.status,
  }
}

export async function searchShaders(filters: Filters, offset: number, signal: AbortSignal) {
  const params = new URLSearchParams({ ...filterFields(filters), offset: String(offset), limit: String(PAGE_SIZE) })
  return readJson<SearchPage>(await fetch(`/api/shaders?${params}`, { signal }))
}

export async function getShader(id: string) {
  return readJson<FullShader>(await fetch(`/api/shaders/${id}`))
}

export async function saveDecision(ids: string[], decision: Decision | null) {
  const body = JSON.stringify({ ids, decision })
  return readJson<{ counts: Counts }>(await fetch('/api/decisions', { method: 'PUT', headers: { 'content-type': 'application/json' }, body }))
}

export async function keepMatching(filters: Filters) {
  const body = JSON.stringify(filterFields(filters))
  return readJson<{ added: string[]; counts: Counts }>(
    await fetch('/api/keep-matching', { method: 'POST', headers: { 'content-type': 'application/json' }, body }),
  )
}
