// Turns one dataset sample (meta.json + shader.json + captions + code) into one shape.
// Used by: the indexer, the curator server, and the PostgreSQL export.

import type { Captions, FullShader, ShaderInput, ShaderPass } from './types.ts'

// ===== NAMED CONSTANTS =====

/** Channel types that need a media file or device. Buffers and keyboard do not. */
const EXTERNAL_MEDIA = ['texture', 'cubemap', 'volume', 'music', 'musicstream', 'mic', 'video', 'webcam']

type RawInput = {
  channel: number
  ctype?: string
  type?: string
  src?: string
  filepath?: string
  sampler?: { filter?: string; wrap?: string; vflip?: string | boolean }
}
type RawPass = { name?: string; type?: string; code?: string; code_chars?: number; inputs?: RawInput[] }
type RawAsset = { ctype?: string; src?: string; bundled?: string }

/** Shadertoy's own record, used when a sample has no meta.json. */
type RawInfo = { id?: string; name?: string; username?: string; description?: string; tags?: string[]; likes?: number; viewed?: number }

export type RawMeta = {
  parent_id?: string | null
  shader_id?: string
  id?: string
  name?: string
  author?: string
  description?: string
  tags?: string[]
  license?: string
  license_source?: string
  likes?: number
  views?: number
  source_url?: string
  renders?: string[]
  passes?: RawPass[]
  external_assets?: RawAsset[]
  render?: { status?: string; render_seconds?: number; compiled?: boolean; grid?: { file: string; nonblack_frac?: number }[] } | null
}

export type RawSample = {
  meta: RawMeta
  shaderJson: { info?: RawInfo; renderpass?: RawPass[] } | null
  captions: Partial<Captions> | null
  code: string
}

// ===== HELPER FUNCTIONS =====

function readInput(raw: RawInput): ShaderInput {
  return {
    channel: raw.channel,
    ctype: raw.ctype ?? raw.type ?? 'texture',
    src: raw.src ?? raw.filepath ?? '',
    filter: raw.sampler?.filter ?? 'linear',
    wrap: raw.sampler?.wrap ?? 'clamp',
    vflip: String(raw.sampler?.vflip ?? 'true') === 'true',
  }
}

function readPasses(sample: RawSample): ShaderPass[] {
  // code.glsl only holds the Image pass; shader.json has the code of every pass.
  const rawPasses = sample.shaderJson?.renderpass ?? sample.meta.passes ?? [{ name: 'Image', type: 'image' }]
  return rawPasses.map((raw) => {
    const type = raw.type ?? 'image'
    const name = raw.name || type
    return {
      name,
      type,
      code: raw.code ?? (type === 'image' ? sample.code : ''),
      inputs: (raw.inputs ?? []).map(readInput),
    }
  })
}

/** Some folders ship no shader.json, so only the Image code is there. */
function lacksCode(sample: RawSample, passes: ShaderPass[]) {
  const hasImageCode = passes.some((pass) => pass.type === 'image' && pass.code.trim() !== '')
  if (!hasImageCode) return true
  if (sample.shaderJson?.renderpass) return false
  return (sample.meta.passes ?? []).some((pass, index) => (pass.code_chars ?? 0) > 0 && passes[index].code === '')
}

// ===== MAIN FUNCTIONS =====

export function shaderIdOf(meta: RawMeta) {
  return meta.shader_id ?? meta.id?.split('/').pop() ?? ''
}

export function externalInputsOf(passes: ShaderPass[]) {
  const types = passes.flatMap((pass) => pass.inputs.map((input) => input.ctype))
  return [...new Set(types.filter((type) => EXTERNAL_MEDIA.includes(type)))]
}

export function readSample(sample: RawSample): FullShader {
  const { meta, captions } = sample
  const info = sample.shaderJson?.info ?? {}
  const passes = readPasses(sample)
  const id = shaderIdOf(meta) || (info.id ?? '')
  return {
    id,
    title: meta.name || info.name || id,
    author: meta.author || info.username || '',
    description: meta.description ?? info.description ?? '',
    tags: meta.tags ?? info.tags ?? [],
    license: meta.license || 'unknown',
    licenseSource: meta.license_source ?? 'unknown',
    likes: meta.likes ?? info.likes ?? 0,
    views: meta.views ?? info.viewed ?? 0,
    sourceUrl: meta.source_url ?? `https://www.shadertoy.com/view/${id}`,
    compiles: meta.render?.compiled ?? null,
    captions: {
      instruction: captions?.instruction ?? '',
      detailed: captions?.detailed ?? '',
      factory: captions?.factory ?? '',
    },
    isIncomplete: lacksCode(sample, passes),
    passes,
  }
}
