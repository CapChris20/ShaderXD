// Reads and writes shader-index.json and the code file next to it.
// It is a normal JSON array with one shader per line, so 120k entries can be
// streamed instead of held in one giant string.

import { closeSync, createReadStream, createWriteStream, mkdirSync, openSync, renameSync, rmSync, writeSync } from 'node:fs'
import { rename } from 'node:fs/promises'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import path from 'node:path'
import { readStoredFile } from './sampleFiles.ts'
import type { FullShader, ShaderIndexEntry } from './types.ts'

export async function writeIndex(file: string, entries: Iterable<ShaderIndexEntry>) {
  const partial = `${file}.partial`
  const stream = createWriteStream(partial)
  let separator = '[\n'
  for (const entry of entries) {
    if (!stream.write(separator + JSON.stringify(entry))) await once(stream, 'drain')
    separator = ',\n'
  }
  stream.end(separator === '[\n' ? '[]\n' : '\n]\n')
  await once(stream, 'finish')
  await rename(partial, file)
}

export async function readIndex(file: string): Promise<ShaderIndexEntry[]> {
  const entries: ShaderIndexEntry[] = []
  for await (const line of createInterface({ input: createReadStream(file), crlfDelay: Infinity })) {
    if (line.startsWith('{')) entries.push(JSON.parse(line.replace(/,$/, '')))
  }
  return entries
}

/** Appends full shaders to the code file and remembers where each one starts. */
export function openCodeWriter(file: string) {
  mkdirSync(path.dirname(file), { recursive: true })
  const partial = `${file}.partial`
  const descriptor = openSync(partial, 'w')
  let position = 0
  return {
    add(shader: FullShader) {
      const line = Buffer.from(`${JSON.stringify(shader)}\n`)
      writeSync(descriptor, line)
      const range = { start: position, length: line.length }
      position += line.length
      return range
    },
    finish() {
      closeSync(descriptor)
      renameSync(partial, file)
    },
    cancel() {
      closeSync(descriptor)
      rmSync(partial)
    },
  }
}

export function loadFullShader(entry: ShaderIndexEntry, codeFile: string): FullShader {
  const outOfDate = `The index is out of date for ${entry.id}. Run: npm run shaders:index`
  let shader: FullShader
  try {
    shader = JSON.parse(readStoredFile({ file: codeFile, ...entry.code }).toString('utf8'))
  } catch {
    throw new Error(outOfDate)
  }
  if (shader.id !== entry.id) throw new Error(outOfDate)
  // Captions can come from a second copy of the shader, so the index has the best ones.
  return { ...shader, captions: entry.captions }
}
