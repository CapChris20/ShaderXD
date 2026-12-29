// One shader in the grid: picture, title, license, description, Keep / Reject.
// Used by: CuratorApp.

import { memo, useEffect, useRef, useState } from 'react'
import type { Decision, ShaderCardData } from './curatorApi.ts'
import { requestThumbnail } from './thumbnailPainter.ts'
import type { Thumbnail } from './thumbnailPainter.ts'

const DRAW_AHEAD = '300px'

type ShaderCardProps = {
  shader: ShaderCardData
  index: number
  onOpen: (index: number) => void
  onFocus: (index: number) => void
  onDecide: (index: number, decision: Decision) => void
}

function LazyPicture({ shader }: { shader: ShaderCardData }) {
  const boxRef = useRef<HTMLDivElement>(null)
  const [thumbnail, setThumbnail] = useState<Thumbnail | null>(shader.hasImage ? { url: `/images/${shader.id}`, problem: null } : null)
  const isWaiting = thumbnail === null

  // Draw only while the card is near the screen.
  useEffect(() => {
    if (!isWaiting) return
    let cancel = () => {}
    const observer = new IntersectionObserver(
      ([entry]) => {
        cancel()
        cancel = entry.isIntersecting ? requestThumbnail(shader.id, setThumbnail) : () => {}
      },
      { rootMargin: DRAW_AHEAD },
    )
    observer.observe(boxRef.current!)
    return () => {
      observer.disconnect()
      cancel()
    }
  }, [shader.id, isWaiting])

  return (
    <div ref={boxRef} className="grid aspect-video place-items-center overflow-hidden bg-black text-xs text-muted">
      {thumbnail?.url && <img src={thumbnail.url} alt="" loading="lazy" className="size-full object-cover" />}
      {thumbnail?.problem && 'No preview available'}
      {isWaiting && 'Drawing'}
    </div>
  )
}

export const ShaderCard = memo(function ShaderCard({ shader, index, onOpen, onFocus, onDecide }: ShaderCardProps) {
  const borderClass = shader.decision === 'keep' ? 'border-keep' : 'border-line hover:border-pink'
  const fadeClass = shader.decision === 'reject' ? 'opacity-45' : ''
  const media = shader.externalInputs.filter((type) => type !== 'texture')
  const needs = shader.isIncomplete ? 'Some code is missing' : media.length > 0 ? `Needs ${media.join(', ')}` : null

  return (
    <article className={`shader-card flex flex-col overflow-hidden rounded-2xl border bg-surface ${borderClass} ${fadeClass}`}>
      <button
        type="button"
        data-card={index}
        className="flex flex-1 cursor-pointer flex-col items-stretch justify-start text-left -outline-offset-2"
        onClick={() => onOpen(index)}
        onFocus={() => onFocus(index)}
      >
        <LazyPicture shader={shader} />
        <span className="block px-4 pt-3">
          <b className="block truncate text-base">{shader.title}</b>
          <span className="block truncate text-sm text-muted">{shader.author || 'Unknown author'}, {shader.likes.toLocaleString()} likes</span>
          <span className="mt-2 flex flex-wrap gap-2 font-mono text-xs">
            {shader.tier && <span className={`rounded px-2 py-0.5 ${shader.tier === 'paid' ? 'bg-keep text-ink' : 'bg-white/10'}`}>{shader.tier === 'paid' ? 'Can sell' : 'Free only'}</span>}
            <span className="rounded bg-white/10 px-2 py-0.5">{shader.license}</span>
            {shader.passType === 'multipass' && <span className="rounded bg-white/10 px-2 py-0.5">multi-pass</span>}
          </span>
          {needs && <span className="mt-2 block text-xs text-ember">{needs}</span>}
          <span className="mt-2 line-clamp-3 text-sm text-white/80">{shader.caption}</span>
        </span>
      </button>
      <div className="grid grid-cols-2 gap-2 p-4">
        <button type="button" className="button button-keep" aria-pressed={shader.decision === 'keep'} aria-label={`Keep ${shader.title}`} onClick={() => onDecide(index, 'keep')}>
          Keep
        </button>
        <button type="button" className="button button-reject" aria-pressed={shader.decision === 'reject'} aria-label={`Reject ${shader.title}`} onClick={() => onDecide(index, 'reject')}>
          Reject
        </button>
      </div>
    </article>
  )
})
