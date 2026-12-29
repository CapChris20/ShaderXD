// Draws card thumbnails on the graphics card, one at a time, for shaders in view.
// Used by: ShaderCard (only when the dataset image was not downloaded).

import { getShader } from './curatorApi.ts'
import { ShaderPlayer } from './shaderPlayer.ts'

// ===== NAMED CONSTANTS =====

const WIDTH = 320
const HEIGHT = 180
/** Later moments are tried when the picture is still black. */
const MOMENTS_SECONDS = [4, 12, 0.5]
const BUFFER_WARMUP_FRAMES = 40
const CACHE_LIMIT = 1500

export type Thumbnail = { url: string | null; problem: string | null }
type Job = { id: string; done: (thumbnail: Thumbnail) => void }

const cache = new Map<string, Thumbnail>()
let queue: Job[] = []
let player: ShaderPlayer | null = null
let canvas: HTMLCanvasElement | null = null
let isRunning = false
let isPaused = false

// ===== HELPER FUNCTIONS =====

function getPlayer() {
  if (player && canvas) return { player, canvas }
  canvas = document.createElement('canvas')
  canvas.width = WIDTH
  canvas.height = HEIGHT
  canvas.addEventListener('webglcontextlost', () => { player = null })
  player = new ShaderPlayer(canvas)
  return { player, canvas }
}

async function paint(id: string): Promise<Thumbnail> {
  const shader = await getShader(id)
  const { player: painter, canvas: surface } = getPlayer()
  const problem = await painter.load(shader)
  if (problem) return { url: null, problem }
  const hasBuffers = shader.passes.some((pass) => pass.type === 'buffer')
  for (const moment of MOMENTS_SECONDS) {
    const frames = hasBuffers ? BUFFER_WARMUP_FRAMES : 1
    painter.restart()
    for (let i = frames - 1; i >= 0; i--) painter.drawFrame(Math.max(0, moment - i / 60), 1 / 60)
    if (!painter.isBlack()) break
  }
  const blob = await new Promise<Blob | null>((resolve) => surface.toBlob(resolve, 'image/jpeg', 0.85))
  return { url: blob && URL.createObjectURL(blob), problem: null }
}

function remember(id: string, thumbnail: Thumbnail) {
  cache.set(id, thumbnail)
  if (cache.size <= CACHE_LIMIT) return
  const [oldestId, oldest] = cache.entries().next().value!
  cache.delete(oldestId)
  if (oldest.url) URL.revokeObjectURL(oldest.url)
}

async function run() {
  if (isRunning) return
  isRunning = true
  while (!isPaused && queue.length > 0) {
    const job = queue.shift()!
    const thumbnail = await paint(job.id).catch((error: Error) => ({ url: null, problem: error.message }))
    remember(job.id, thumbnail)
    job.done(thumbnail)
    // Let scrolling and clicks through between shaders.
    await new Promise((resolve) => setTimeout(resolve, 4))
  }
  isRunning = false
}

// ===== MAIN FUNCTIONS =====

/** Asks for a thumbnail. Call the returned function when the card leaves the screen. */
export function requestThumbnail(id: string, done: (thumbnail: Thumbnail) => void) {
  const known = cache.get(id)
  if (known) {
    done(known)
    return () => {}
  }
  const job = { id, done }
  queue.push(job)
  void run()
  return () => { queue = queue.filter((item) => item !== job) }
}

/** The live preview gets the graphics card to itself while it is open. */
export function pauseThumbnails(paused: boolean) {
  isPaused = paused
  if (!paused) void run()
}
