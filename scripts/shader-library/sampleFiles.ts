// Reads samples from metadata.parquet files, .tar shards, or plain sample folders.
// Used by: the indexer, the curator server, and the PostgreSQL export.

import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs'
import path from 'node:path'
import { asyncBufferFromFile, parquetReadObjects } from 'hyparquet'
import type { RawSample } from './readSample.ts'
import type { Captions, RendersLocation } from './types.ts'

// ===== NAMED CONSTANTS =====

const TAR_BLOCK = 512
const PNG_SIGNATURE = '89504e470d0a1a0a'
/** Smaller PNGs are treated as blank. */
const MIN_THUMBNAIL_BYTES = 5 * 1024

export type ParquetRow = RawSample & { shard: string; byteStart: number; byteLength: number; fileCount: number }
export type StoredFile = { name: string; file: string; start: number; length: number }

// ===== HELPER FUNCTIONS =====

function parseJson<T>(text: unknown, fallback: T): T {
  if (typeof text !== 'string' || !text) return fallback
  try {
    return JSON.parse(text) as T
  } catch {
    return fallback
  }
}

function readBytes(descriptor: number, start: number, length: number) {
  const buffer = Buffer.alloc(length)
  readSync(descriptor, buffer, 0, length, start)
  return buffer
}

function textField(header: Buffer, start: number, length: number) {
  return header.toString('utf8', start, start + length).split('\0')[0]
}

/** Long names are stored in an extra "pax" record before the file: "<len> path=<name>\n". */
function paxPath(body: Buffer) {
  return /(?:^|\n)\d+ path=([^\n]*)\n/.exec(body.toString('utf8'))?.[1]
}

// ===== MAIN FUNCTIONS =====

/** Lists files in a byte range of a tar, lazily, without unpacking it. */
export function* listTarFiles(file: string, start: number, length: number): Generator<StoredFile> {
  const descriptor = openSync(file, 'r')
  try {
    let longName: string | undefined
    let offset = start
    while (offset + TAR_BLOCK <= start + length) {
      const header = readBytes(descriptor, offset, TAR_BLOCK)
      if (header[0] === 0) return
      const size = parseInt(textField(header, 124, 12).trim() || '0', 8)
      const kind = String.fromCharCode(header[156])
      const bodyStart = offset + TAR_BLOCK
      offset = bodyStart + Math.ceil(size / TAR_BLOCK) * TAR_BLOCK
      if (kind === 'x') {
        longName = paxPath(readBytes(descriptor, bodyStart, size))
        continue
      }
      const folder = textField(header, 345, 155)
      const shortName = textField(header, 0, 100)
      const name = longName ?? (folder ? `${folder}/${shortName}` : shortName)
      longName = undefined
      if (kind === '0' || kind === '\0') yield { name, file, start: bodyStart, length: size }
    }
  } finally {
    closeSync(descriptor)
  }
}

export function* listRenderFiles(renders: RendersLocation, id: string, root: string): Generator<StoredFile> {
  const location = path.resolve(root, renders.kind === 'tar' ? renders.file : renders.path)
  if (!existsSync(location)) return
  if (renders.kind === 'tar') {
    for (const entry of listTarFiles(location, renders.start, renders.length)) {
      if (entry.name.startsWith(`${id}/renders/`)) yield { ...entry, name: entry.name.slice(`${id}/renders/`.length) }
    }
    return
  }
  for (const name of readdirSync(location, { recursive: true, encoding: 'utf8' }).sort()) {
    const file = path.join(location, name)
    const info = statSync(file)
    if (info.isFile()) yield { name: name.replaceAll(path.sep, '/'), file, start: 0, length: info.size }
  }
}

export function readStoredFile(stored: { file: string; start: number; length: number }) {
  const descriptor = openSync(stored.file, 'r')
  try {
    return readBytes(descriptor, stored.start, stored.length)
  } finally {
    closeSync(descriptor)
  }
}

/** First real PNG render: skips missing, blank (under 5 KB) and all-black images. */
export function pickThumbnail(renders: RendersLocation, id: string, root: string, blackFiles: Set<string>) {
  for (const stored of listRenderFiles(renders, id, root)) {
    const isCandidate = /^[^/]+\.png$/i.test(stored.name) && stored.length >= MIN_THUMBNAIL_BYTES
    if (!isCandidate || blackFiles.has(stored.name)) continue
    const signature = readStoredFile({ ...stored, length: 8 }).toString('hex')
    if (signature === PNG_SIGNATURE) return stored
  }
  return null
}

export async function readParquetRows(file: string): Promise<ParquetRow[]> {
  const rows = await parquetReadObjects({ file: await asyncBufferFromFile(file) })
  return rows.map((row) => ({
    meta: parseJson(row.meta_json, {}),
    shaderJson: parseJson(row.shader_json, null),
    captions: (row.captions ?? null) as Partial<Captions> | null,
    code: String(row.code ?? ''),
    shard: String(row.shard ?? ''),
    byteStart: Number(row.byte_start ?? 0),
    byteLength: Number(row.byte_len ?? 0),
    fileCount: Number(row.n_files ?? 0),
  }))
}

export function readSampleFolder(folder: string): RawSample {
  const read = (name: string) => {
    const file = path.join(folder, name)
    return existsSync(file) ? readFileSync(file, 'utf8') : ''
  }
  const codeFile = readdirSync(folder).find((name) => /^code\./.test(name))
  return {
    meta: parseJson(read('meta.json'), {}),
    shaderJson: parseJson(read('shader.json'), null),
    captions: parseJson(read('captions.json'), null),
    code: codeFile ? read(codeFile) : '',
  }
}
