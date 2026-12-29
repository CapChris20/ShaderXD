// Large live preview with full code. Used by: CuratorApp.

import { useEffect, useRef, useState } from 'react'
import { getShader } from './curatorApi.ts'
import type { Decision, FullShader, ShaderCardData } from './curatorApi.ts'
import { ShaderPlayer } from './shaderPlayer.ts'
import { pauseThumbnails } from './thumbnailPainter.ts'

// ===== NAMED CONSTANTS =====

const PREVIEW_WIDTH = 960
const PREVIEW_HEIGHT = 540
const LONGEST_STEP_SECONDS = 0.1

type PreviewState = { status: 'loading' | 'running' | 'failed'; message: string }

// ===== HELPER FUNCTIONS =====

function followMouse(canvas: HTMLCanvasElement, player: ShaderPlayer) {
  canvas.onpointerdown = (event) => {
    canvas.setPointerCapture(event.pointerId)
    const [x, y] = pointerPosition(canvas, event)
    player.mouse = [x, y, x, y]
  }
  canvas.onpointermove = (event) => {
    if (event.buttons === 0) return
    const [x, y] = pointerPosition(canvas, event)
    player.mouse = [x, y, player.mouse[2], -Math.abs(player.mouse[3])]
  }
  canvas.onpointerup = () => {
    player.mouse = [player.mouse[0], player.mouse[1], -Math.abs(player.mouse[2]), -Math.abs(player.mouse[3])]
  }
}

function pointerPosition(canvas: HTMLCanvasElement, event: PointerEvent) {
  const box = canvas.getBoundingClientRect()
  return [((event.clientX - box.left) / box.width) * canvas.width, (1 - (event.clientY - box.top) / box.height) * canvas.height] as const
}

// ===== LIVE PREVIEW =====

function LivePreview({ shader }: { shader: FullShader }) {
  const holderRef = useRef<HTMLDivElement>(null)
  const [state, setState] = useState<PreviewState>({ status: 'loading', message: '' })
  const [isPlaying, setIsPlaying] = useState(() => !window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  const isPlayingRef = useRef(isPlaying)
  useEffect(() => { isPlayingRef.current = isPlaying }, [isPlaying])

  useEffect(() => {
    // Each shader gets its own canvas, so the old graphics context can be released.
    const canvas = document.createElement('canvas')
    canvas.width = PREVIEW_WIDTH
    canvas.height = PREVIEW_HEIGHT
    canvas.className = 'size-full touch-none'
    holderRef.current!.append(canvas)
    let player: ShaderPlayer | null = null
    let animation = 0
    // Closing the preview also loses the context, which is not an error.
    let isActive = true

    async function start() {
      player = new ShaderPlayer(canvas)
      followMouse(canvas, player)
      canvas.addEventListener('webglcontextlost', () => {
        cancelAnimationFrame(animation)
        if (isActive) setState({ status: 'failed', message: 'This shader was too heavy for the graphics card.' })
      })
      const problem = await player.load(shader)
      if (problem === 'cancelled' || !isActive) return
      if (problem) return setState({ status: 'failed', message: problem })
      setState({ status: 'running', message: player.missing.length > 0 ? `Not simulated here: ${player.missing.join(', ')}. The result can differ from Shadertoy.` : '' })
      let time = 0
      let previous = performance.now()
      const tick = (now: number) => {
        const step = Math.min((now - previous) / 1000, LONGEST_STEP_SECONDS)
        previous = now
        if (isPlayingRef.current || player!.frame === 0) {
          time += step
          player!.drawFrame(time, step)
        }
        animation = requestAnimationFrame(tick)
      }
      animation = requestAnimationFrame(tick)
    }
    start().catch((error: Error) => setState({ status: 'failed', message: error.message }))

    return () => {
      isActive = false
      cancelAnimationFrame(animation)
      player?.destroy()
      canvas.remove()
    }
  }, [shader])

  return (
    <div>
      <div className="relative aspect-video overflow-hidden rounded-xl bg-black">
        <div ref={holderRef} className="absolute inset-0" role="img" aria-label={`Live preview of ${shader.title}`} />
        {state.status === 'loading' && <p className="absolute inset-0 grid place-items-center text-muted">Compiling</p>}
        {state.status === 'failed' && (
          <pre className="absolute inset-0 overflow-auto bg-black p-4 font-mono text-sm whitespace-pre-wrap" role="alert">{state.message}</pre>
        )}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button type="button" className="button" disabled={state.status !== 'running'} onClick={() => setIsPlaying(!isPlaying)}>
          {isPlaying ? 'Pause' : 'Play'}
        </button>
        {state.status === 'running' && state.message && <p className="text-sm text-ember">{state.message}</p>}
      </div>
    </div>
  )
}

// ===== MAIN FUNCTION =====

type ShaderModalProps = {
  card: ShaderCardData
  onClose: () => void
  onDecide: (decision: Decision) => void
  onMove: (step: number) => void
}

export function ShaderModal({ card, onClose, onDecide, onMove }: ShaderModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const [shader, setShader] = useState<FullShader | null>(null)
  const [problem, setProblem] = useState('')

  useEffect(() => {
    dialogRef.current!.showModal()
    pauseThumbnails(true)
    return () => pauseThumbnails(false)
  }, [])

  useEffect(() => {
    let isCurrent = true
    setProblem('')
    getShader(card.id).then(
      (loaded) => isCurrent && setShader(loaded),
      (error: Error) => isCurrent && setProblem(error.message),
    )
    return () => { isCurrent = false }
  }, [card.id])

  const current = shader?.id === card.id ? shader : null
  const licenseNote = current?.licenseSource === 'default' ? 'The author stated no license, so Shadertoy’s default applies.' : ''

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="shader-title"
      className="m-auto max-h-[94dvh] w-[min(1100px,96vw)] overflow-auto rounded-2xl border border-line bg-surface p-5 text-bone backdrop:bg-black/80"
      onClose={onClose}
      onClick={(event) => event.target === dialogRef.current && dialogRef.current.close()}
    >
      <header className="mb-4 flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 id="shader-title" className="text-2xl font-bold break-words">{card.title}</h2>
          <p className="text-sm text-muted">{card.author || 'Unknown author'}, {card.license}</p>
        </div>
        <button type="button" className="button shrink-0" onClick={() => dialogRef.current!.close()}>Close</button>
      </header>

      {problem && <p role="alert" className="text-ember">{problem}</p>}
      {current ? <LivePreview key={current.id} shader={current} /> : <div className="aspect-video rounded-xl bg-black" />}

      <div className="my-4 flex flex-wrap gap-2">
        <button type="button" className="button button-keep" aria-pressed={card.decision === 'keep'} onClick={() => onDecide('keep')}>Keep (Y)</button>
        <button type="button" className="button button-reject" aria-pressed={card.decision === 'reject'} onClick={() => onDecide('reject')}>Reject (N)</button>
        <button type="button" className="button ml-auto" onClick={() => onMove(-1)}>Previous</button>
        <button type="button" className="button" onClick={() => onMove(1)}>Next</button>
      </div>

      {current && (
        <>
          <p className="max-w-[75ch]">{current.captions.detailed || current.description}</p>
          <p className="mt-2 text-sm text-muted">
            {licenseNote} <a className="text-mint underline" href={current.sourceUrl} target="_blank" rel="noreferrer">View on Shadertoy</a>
          </p>
          {current.passes.map((pass) => (
            <section key={pass.name} className="mt-4">
              <h3 className="mb-2 font-bold">{pass.name}</h3>
              <pre tabIndex={0} className="max-h-96 overflow-auto rounded-xl bg-ink p-4 font-mono text-xs"><code>{pass.code}</code></pre>
            </section>
          ))}
        </>
      )}
    </dialog>
  )
}
