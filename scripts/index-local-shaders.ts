// Scans the local shadertoy data and writes shader-index.json.
// Flow: find files → read parquet rows and sample folders → merge by id → write → report.

import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { openCodeWriter, writeIndex } from './shader-library/indexFile.ts'
import { licenseFamily } from './shader-library/licenses.ts'
import { CODE_FILE, DEFAULT_DATA_DIR, INDEX_FILE } from './shader-library/projectPaths.ts'
import { externalInputsOf, readSample } from './shader-library/readSample.ts'
import type { RawSample } from './shader-library/readSample.ts'
import { pickThumbnail, readParquetRows, readSampleFolder } from './shader-library/sampleFiles.ts'
import type { RendersLocation, ShaderIndexEntry } from './shader-library/types.ts'

// ===== NAMED CONSTANTS =====

const PREVIEW_CHARS = 500

const DOWNLOAD_HELP = `
Recommended: all code, metadata and captions, about 0.5 GB.
  npm run shaders:download

With the rendered images for a few folders, 0.4 to 3 GB per folder:
  npm run shaders:download -- --prefix sc,NX --renders

The same thing with Hugging Face's own tool (slow: it lists the whole repository
first, and on macOS or Windows folders like Ms and ms overwrite each other):
  hf download 3dcodeverse/3dcodeverse-2m --repo-type dataset --include "shadertoy/??/metadata.parquet" --local-dir ./data/3dcodeverse

Every sample folder including images, about 211 GB. Older installs call the tool huggingface-cli:
  hf download 3dcodeverse/3dcodeverse-2m --repo-type dataset --include "shadertoy/??/*" --local-dir ./data/3dcodeverse
`

// ===== HELPER FUNCTIONS =====

function relativeToIndex(file: string) {
  return path.relative(path.dirname(INDEX_FILE), file).replaceAll(path.sep, '/')
}

function hasCaption(entry: ShaderIndexEntry) {
  return Object.values(entry.captions).some(Boolean)
}

type CodeWriter = ReturnType<typeof openCodeWriter>

function buildEntry(raw: RawSample, codeWriter: CodeWriter, renders: RendersLocation | null, folderPath: string): ShaderIndexEntry {
  const shader = readSample(raw)
  const root = path.dirname(INDEX_FILE)
  const blackFiles = new Set(
    (raw.meta.render?.grid ?? []).filter((image) => image.nonblack_frac === 0).map((image) => image.file),
  )
  const thumbnail = renders ? pickThumbnail(renders, shader.id, root, blackFiles) : null
  const thumbnailFile = thumbnail ? relativeToIndex(thumbnail.file) : ''
  const isInsideTar = renders?.kind === 'tar'
  const { passes, ...details } = shader
  return {
    ...details,
    subset: raw.meta.id?.split('/').at(-2) ?? shader.id.slice(0, 2),
    folderPath,
    passType: passes.some((pass) => !['image', 'common'].includes(pass.type)) ? 'multipass' : 'image',
    hasCommon: passes.some((pass) => pass.type === 'common'),
    externalInputs: externalInputsOf(passes),
    thumbnailPath: thumbnail ? (isInsideTar ? `${thumbnailFile}#${shader.id}/renders/${thumbnail.name}` : thumbnailFile) : null,
    thumbnailBytes: thumbnail && isInsideTar ? { start: thumbnail.start, length: thumbnail.length } : null,
    glslPreview: (passes.find((pass) => pass.type === 'image')?.code ?? '').slice(0, PREVIEW_CHARS),
    code: codeWriter.add(shader),
    renders,
  }
}

/** Same shader found twice: keep the first, fill in captions or images it lacks. */
function mergeDuplicate(first: ShaderIndexEntry, second: ShaderIndexEntry): ShaderIndexEntry {
  const merged = hasCaption(first) ? first : { ...first, captions: second.captions }
  if (merged.thumbnailPath || !second.thumbnailPath) return merged
  const { thumbnailPath, thumbnailBytes, renders } = second
  return { ...merged, thumbnailPath, thumbnailBytes, renders }
}

function countBy(entries: ShaderIndexEntry[], label: (entry: ShaderIndexEntry) => string) {
  const groups = Map.groupBy(entries, label)
  return Object.fromEntries([...groups].map(([name, group]) => [name, group.length]).sort((a, b) => Number(b[1]) - Number(a[1])))
}

// ===== MAIN FUNCTION =====

async function main() {
  // 1. Read options and stop early when nothing is downloaded.
  const { values } = parseArgs({ options: { dir: { type: 'string', default: DEFAULT_DATA_DIR } } })
  const dataDir = path.resolve(values.dir)
  if (!existsSync(dataDir)) {
    console.log(`No shader data at ${dataDir}\n${DOWNLOAD_HELP}`)
    process.exitCode = 1
    return
  }

  // 2. Find parquet files first, because the captions in the archives are often empty.
  const files = readdirSync(dataDir, { recursive: true, encoding: 'utf8' }).sort()
  const parquetFiles = files.filter((name) => path.basename(name) === 'metadata.parquet')
  const metaFiles = files.filter((name) => path.basename(name) === 'meta.json')

  const codeWriter = openCodeWriter(CODE_FILE)
  const shaders = new Map<string, ShaderIndexEntry>()
  const problems: string[] = []
  let duplicates = 0
  function add(entry: ShaderIndexEntry, origin: string) {
    if (!entry.id) return void problems.push(`${origin}: a shader without id, author and license record`)
    const existing = shaders.get(entry.id)
    if (existing) duplicates++
    shaders.set(entry.id, existing ? mergeDuplicate(existing, entry) : entry)
  }

  // 3. Index every parquet row.
  for (const name of parquetFiles) {
    const file = path.join(dataDir, name)
    try {
      const rows = await readParquetRows(file)
      for (const row of rows) {
        const tar = path.join(path.dirname(file), row.shard)
        const renders: RendersLocation | null =
          row.shard && existsSync(tar)
            ? { kind: 'tar', file: relativeToIndex(tar), start: row.byteStart, length: row.byteLength }
            : null
        add(buildEntry(row, codeWriter, renders, relativeToIndex(renders ? tar : file)), name)
      }
    } catch (error) {
      problems.push(`${name}: ${(error as Error).message}`)
    }
  }

  // 4. Index unpacked sample folders.
  for (const name of metaFiles) {
    const folder = path.dirname(path.join(dataDir, name))
    const location = relativeToIndex(folder)
    try {
      add(buildEntry(readSampleFolder(folder), codeWriter, { kind: 'folder', path: `${location}/renders` }, location), name)
    } catch (error) {
      problems.push(`${name}: ${(error as Error).message}`)
    }
  }

  // 5. Stop when the folder held nothing usable, instead of writing an empty index.
  if (shaders.size === 0) {
    codeWriter.cancel()
    console.log(`Found no shaders in ${dataDir}\n${problems.slice(0, 5).join('\n')}\n${DOWNLOAD_HELP}`)
    process.exitCode = 1
    return
  }

  // 6. Write the index, most liked first, and report.
  const entries = [...shaders.values()].sort((a, b) => b.likes - a.likes || b.views - a.views || (a.id < b.id ? -1 : 1))
  codeWriter.finish()
  await writeIndex(INDEX_FILE, entries)
  console.log(`Indexed ${entries.length} shaders (${duplicates} duplicates merged) into ${INDEX_FILE}`)
  console.log('License:', countBy(entries, (entry) => licenseFamily(entry.license)))
  console.log('Passes:', countBy(entries, (entry) => entry.passType))
  console.log('Compiled in the dataset:', countBy(entries, (entry) => String(entry.compiles ?? 'not recorded')))
  console.log('Need outside media:', entries.filter((entry) => entry.externalInputs.length > 0).length)
  console.log('Missing the code of some passes:', entries.filter((entry) => entry.isIncomplete).length)
  console.log('With captions:', entries.filter(hasCaption).length)
  console.log('With a downloaded image:', entries.filter((entry) => entry.thumbnailPath).length)
  if (problems.length > 0) console.warn(`${problems.length} skipped, for example:\n${[...new Set(problems)].slice(0, 5).join('\n')}`)
  console.log('Next: npm run curator')
}

await main()
