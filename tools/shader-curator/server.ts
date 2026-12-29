// Local curation server. Listens on this computer only.
// Flow: load index → load saved decisions → API routes → Vite serves the page.

import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import path from 'node:path'
import express from 'express'
import type { Request, Response } from 'express'
import { createServer as createVite } from 'vite'
import { loadFullShader, readIndex } from '../../scripts/shader-library/indexFile.ts'
import { LICENSE_FAMILIES } from '../../scripts/shader-library/licenses.ts'
import { CODE_FILE, INDEX_FILE, PROJECT_ROOT, SELECTED_FILE, TEXTURE_DIR } from '../../scripts/shader-library/projectPaths.ts'
import { readStoredFile } from '../../scripts/shader-library/sampleFiles.ts'
import { readSelected, writeSelected } from '../../scripts/shader-library/selectedFile.ts'
import type { Decision } from '../../scripts/shader-library/selectedFile.ts'
import { findShaders, prepareForSearch } from './shaderSearch.ts'
import type { Filters, SearchableShader, StatusFilter } from './shaderSearch.ts'

// ===== NAMED CONSTANTS =====

const HOST = '127.0.0.1'
const PORT = Number(process.env.CURATOR_PORT ?? 4400)
const MAX_PAGE_SIZE = 200

// ===== HELPER FUNCTIONS =====

function readFilters(source: Record<string, unknown>): Filters {
  const list = (value: unknown) => String(value ?? '').split(',').filter(Boolean)
  const status = String(source.status ?? 'all')
  return {
    query: String(source.query ?? ''),
    licenses: LICENSE_FAMILIES.filter((family) => list(source.licenses).includes(family)),
    passTypes: (['image', 'multipass'] as const).filter((type) => list(source.passTypes).includes(type)),
    runsHere: String(source.runsHere) === 'true',
    status: (['undecided', 'keep', 'reject'].includes(status) ? status : 'all') as StatusFilter,
  }
}

// ===== MAIN FUNCTION =====

async function main() {
  // 1. Load the index and earlier decisions.
  if (!existsSync(INDEX_FILE) || !existsSync(CODE_FILE)) {
    console.error('No shader index yet. Run: npm run shaders:download, then npm run shaders:index')
    process.exitCode = 1
    return
  }
  const shaders: SearchableShader[] = (await readIndex(INDEX_FILE)).map(prepareForSearch)
  const byId = new Map(shaders.map((shader) => [shader.entry.id, shader.entry]))
  const saved = readSelected(SELECTED_FILE)
  const decisions = new Map<string, Decision>([
    ...saved.rejected.map((id) => [id, 'reject'] as const),
    ...saved.selected.map((id) => [id, 'keep'] as const),
  ])

  function counts() {
    const all = [...decisions.values()]
    const kept = all.filter((decision) => decision === 'keep').length
    return { total: shaders.length, kept, rejected: all.length - kept }
  }
  function findEntry(request: Request, response: Response) {
    const entry = byId.get(String(request.params.id))
    if (!entry) response.status(404).json({ error: 'No shader with that id' })
    return entry
  }

  const app = express()
  app.disable('x-powered-by')
  app.use(express.json({ limit: '10mb' }))

  // 2. Search, one page at a time.
  app.get('/api/shaders', (request, response) => {
    const matches = findShaders(shaders, readFilters(request.query), decisions)
    const offset = Math.max(0, Number(request.query.offset) || 0)
    const limit = Math.min(MAX_PAGE_SIZE, Number(request.query.limit) || 60)
    const items = matches.slice(offset, offset + limit).map(({ entry }) => ({
      id: entry.id,
      title: entry.title,
      author: entry.author,
      license: entry.license,
      caption: entry.captions.detailed || entry.captions.instruction || entry.description,
      likes: entry.likes,
      passType: entry.passType,
      externalInputs: entry.externalInputs,
      isIncomplete: entry.isIncomplete,
      hasImage: entry.thumbnailPath !== null,
      decision: decisions.get(entry.id) ?? null,
    }))
    response.json({ matching: matches.length, items, counts: counts() })
  })

  // 3. Full code for the live preview.
  app.get('/api/shaders/:id', (request, response) => {
    const entry = findEntry(request, response)
    if (entry) response.json(loadFullShader(entry, CODE_FILE))
  })

  // 4. Downloaded images, read straight out of the archives, and stock textures.
  app.get('/images/:id', (request, response) => {
    const entry = findEntry(request, response)
    if (!entry) return
    if (!entry.thumbnailPath) return void response.status(404).end()
    const file = path.resolve(PROJECT_ROOT, entry.thumbnailPath.split('#')[0])
    response.type('image/png').set('cache-control', 'max-age=3600')
    if (entry.thumbnailBytes) response.send(readStoredFile({ file, ...entry.thumbnailBytes }))
    else response.sendFile(file, { dotfiles: 'allow' })
  })
  app.use('/textures', express.static(TEXTURE_DIR, { index: false, maxAge: '1d' }), (_request, response) => void response.status(404).end())

  // 5. Keep, reject, clear, and keep everything that matches.
  app.put('/api/decisions', (request, response) => {
    const { ids, decision } = request.body as { ids?: unknown; decision?: unknown }
    const isValid = Array.isArray(ids) && ids.every((id) => byId.has(id)) && ['keep', 'reject', null].includes(decision as string | null)
    if (!isValid) return void response.status(400).json({ error: 'Expected known shader ids and keep, reject or null' })
    for (const id of ids as string[]) {
      if (decision === null) decisions.delete(id)
      else decisions.set(id, decision as Decision)
    }
    writeSelected(SELECTED_FILE, decisions)
    response.json({ counts: counts() })
  })
  app.post('/api/keep-matching', (request, response) => {
    // Shaders already rejected by hand stay rejected.
    const matches = findShaders(shaders, readFilters(request.body ?? {}), decisions)
    const added = matches.map(({ entry }) => entry.id).filter((id) => !decisions.has(id))
    for (const id of added) decisions.set(id, 'keep')
    writeSelected(SELECTED_FILE, decisions)
    response.json({ added, counts: counts() })
  })

  // 6. Serve the page through Vite and start listening.
  const server = createServer(app)
  const vite = await createVite({
    configFile: path.join(import.meta.dirname, 'vite.config.ts'),
    root: import.meta.dirname,
    server: { middlewareMode: true, hmr: { server } },
  })
  app.use(vite.middlewares)
  server.on('error', (error: NodeJS.ErrnoException) => {
    const isBusy = error.code === 'EADDRINUSE'
    console.error(isBusy ? `Port ${PORT} is in use. Try: CURATOR_PORT=4401 npm run curator` : error.message)
    process.exit(1)
  })
  server.listen(PORT, HOST, () => console.log(`${shaders.length} shaders ready at http://${HOST}:${PORT}`))
}

await main()
