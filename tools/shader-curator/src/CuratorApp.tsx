// Search, filter and curate the shader library.
// Flow: filters → fetch a page → grid loads more on scroll → Y / N saves decisions.

import { useCallback, useEffect, useRef, useState } from 'react'
import { IS_HOSTED, keepMatching, picksAsJson, saveDecision, searchShaders } from './curatorApi.ts'
import type { Counts, Decision, Filters, LicenseFamily, PassType, ShaderCardData, StatusFilter, Tier } from './curatorApi.ts'
import { ShaderCard } from './ShaderCard.tsx'
import { ShaderModal } from './ShaderModal.tsx'

// ===== NAMED CONSTANTS =====

const SEARCH_DELAY_MS = 120
const LOAD_AHEAD = '1200px'
const PREVIEW_LOAD_AHEAD = 5
const LICENSES: LicenseFamily[] = ['MIT', 'CC0', 'CC BY', 'CC BY-NC-SA', 'Other']
const PASS_TYPES: { value: PassType; label: string }[] = [
  { value: 'image', label: 'Single pass' },
  { value: 'multipass', label: 'Multi-pass' },
]
const TIERS: { value: Tier; label: string }[] = [
  { value: 'paid', label: 'Can sell' },
  { value: 'free', label: 'Free only' },
]
const STATUSES: { value: StatusFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'undecided', label: 'Undecided' },
  { value: 'keep', label: 'Kept' },
  { value: 'reject', label: 'Rejected' },
]
const NO_FILTERS: Filters = { query: '', licenses: [], passTypes: [], runsHere: false, status: 'all' }

// ===== HELPER FUNCTIONS =====

function toggle<T>(list: T[], value: T) {
  return list.includes(value) ? list.filter((item) => item !== value) : [...list, value]
}

function focusCard(index: number) {
  document.querySelector<HTMLButtonElement>(`[data-card="${index}"]`)?.focus()
}

function columnCount(grid: HTMLElement | null) {
  return grid ? getComputedStyle(grid).gridTemplateColumns.split(' ').length : 1
}

// ===== MAIN FUNCTION =====

export function CuratorApp() {
  const [filters, setFilters] = useState(NO_FILTERS)
  const [items, setItems] = useState<ShaderCardData[]>([])
  const [matching, setMatching] = useState<number | null>(null)
  const [counts, setCounts] = useState<Counts>({ total: 0, kept: 0, rejected: 0 })
  const [openIndex, setOpenIndex] = useState<number | null>(null)
  const [justKept, setJustKept] = useState<string[]>([])
  const [hasCopied, setHasCopied] = useState(false)
  const [problem, setProblem] = useState('')
  const [reloadNumber, setReloadNumber] = useState(0)

  const gridRef = useRef<HTMLDivElement>(null)
  const endRef = useRef<HTMLDivElement>(null)
  const focusedRef = useRef(0)
  const itemsRef = useRef(items)
  useEffect(() => { itemsRef.current = items }, [items])
  const showProblem = useCallback((error: Error) => {
    if (error.name !== 'AbortError') setProblem(IS_HOSTED ? error.message : `${error.message}. Is the curator still running in the terminal?`)
  }, [])

  // First page, whenever the filters change.
  useEffect(() => {
    const abort = new AbortController()
    const timer = window.setTimeout(() => {
      searchShaders(filters, 0, abort.signal).then((page) => {
        setItems(page.items)
        setMatching(page.matching)
        setCounts(page.counts)
        setProblem('')
        focusedRef.current = 0
      }, showProblem)
    }, SEARCH_DELAY_MS)
    return () => {
      window.clearTimeout(timer)
      abort.abort()
    }
  }, [filters, reloadNumber, showProblem])

  // Next page, when the end of the grid (or of the open preview list) comes near.
  // Decided shaders leave a status filter on the server, so only count those still in it.
  const loadedMatching = items.filter((item) => filters.status === 'all' || (item.decision ?? 'undecided') === filters.status).length
  const hasMore = matching !== null && loadedMatching < matching
  const isPreviewNearEnd = openIndex !== null && openIndex >= items.length - PREVIEW_LOAD_AHEAD
  useEffect(() => {
    if (!hasMore || items.length === 0) return
    const abort = new AbortController()
    function loadMore() {
      searchShaders(filters, loadedMatching, abort.signal).then((page) => {
        setItems((shown) => {
          const shownIds = new Set(shown.map((item) => item.id))
          return [...shown, ...page.items.filter((item) => !shownIds.has(item.id))]
        })
        setMatching(page.matching)
      }, showProblem)
    }
    if (isPreviewNearEnd) {
      loadMore()
      return () => abort.abort()
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return
      observer.disconnect()
      loadMore()
    }, { rootMargin: LOAD_AHEAD })
    observer.observe(endRef.current!)
    return () => {
      observer.disconnect()
      abort.abort()
    }
    // A filter change replaces `items`, which restarts this effect with the new filters.
  }, [items, loadedMatching, hasMore, isPreviewNearEnd, showProblem])

  const applyDecision = useCallback((ids: string[], decision: Decision | null) => {
    setHasCopied(false)
    const changed = new Set(ids)
    setItems((shown) => shown.map((item) => (changed.has(item.id) ? { ...item, decision } : item)))
  }, [])

  const decide = useCallback((index: number, decision: Decision | null) => {
    const shader = itemsRef.current[index]
    if (!shader) return
    applyDecision([shader.id], decision)
    saveDecision([shader.id], decision).then((saved) => setCounts(saved.counts), (error: Error) => {
      applyDecision([shader.id], shader.decision)
      showProblem(error)
    })
  }, [applyDecision, showProblem])

  /** Pressing the button that is already on clears the decision. */
  const decideByClick = useCallback((index: number, decision: Decision) => {
    decide(index, itemsRef.current[index]?.decision === decision ? null : decision)
  }, [decide])

  const moveTo = useCallback((index: number) => {
    const target = Math.max(0, Math.min(index, itemsRef.current.length - 1))
    focusedRef.current = target
    if (openIndex !== null) setOpenIndex(target)
    else focusCard(target)
  }, [openIndex])

  // Y keep, N reject, arrows move. Works in the grid and in the live preview.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const target = event.target as HTMLElement
      const isTyping = target.matches('input, textarea, pre')
      if (isTyping || event.ctrlKey || event.metaKey || event.altKey) return
      const index = focusedRef.current
      const columns = columnCount(gridRef.current)
      const steps: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns }
      const key = event.key.toLowerCase()
      const isArrow = event.key in steps && (openIndex === null || event.key === 'ArrowLeft' || event.key === 'ArrowRight')
      if (isArrow) {
        event.preventDefault()
        // Arrows start on the first card when nothing in the grid is focused yet.
        const isStarting = openIndex === null && !target.closest('article')
        return moveTo(isStarting ? index : index + steps[event.key])
      }
      if (key !== 'y' && key !== 'n') return
      event.preventDefault()
      if (event.repeat) return
      decide(index, key === 'y' ? 'keep' : 'reject')
      moveTo(index + 1)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [decide, moveTo, openIndex])

  const open = useCallback((index: number) => {
    focusedRef.current = index
    setOpenIndex(index)
  }, [])
  const rememberFocus = useCallback((index: number) => { focusedRef.current = index }, [])

  function closeModal() {
    setOpenIndex(null)
    // After the dialog is gone, return to the card that was last shown.
    window.setTimeout(() => focusCard(focusedRef.current))
  }

  async function keepAllMatching() {
    try {
      const { added, counts: newCounts } = await keepMatching(filters)
      setJustKept(added)
      setCounts(newCounts)
      applyDecision(added, 'keep')
    } catch (error) {
      showProblem(error as Error)
    }
  }

  async function undoKeepAll() {
    try {
      const saved = await saveDecision(justKept, null)
      applyDecision(justKept, null)
      setCounts(saved.counts)
      setJustKept([])
    } catch (error) {
      showProblem(error as Error)
    }
  }

  function copyPicks() {
    navigator.clipboard.writeText(picksAsJson()).then(() => setHasCopied(true), () => setProblem('The browser did not allow copying'))
  }

  const change = (part: Partial<Filters>) => {
    setJustKept([])
    setFilters((current) => ({ ...current, ...part }))
  }
  const openCard = openIndex === null ? undefined : items[openIndex]
  const matchingLabel = matching === null ? 'Loading' : `${matching.toLocaleString()} of ${counts.total.toLocaleString()} shaders`

  return (
    <>
      <header className="sticky top-0 z-10 border-b border-line bg-ink/95 px-5 py-4">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
          <h1 className="text-xl font-bold">Shader curator</h1>
          <input
            type="search"
            aria-label="Search shaders"
            className="min-h-11 min-w-56 flex-1 rounded-lg border border-line bg-surface px-4"
            placeholder="Search: neon, retrowave, ocean, tunnel"
            value={filters.query}
            onChange={(event) => change({ query: event.target.value })}
          />
          <p className="font-mono text-sm" aria-live="polite">
            <span className="text-keep">{counts.kept.toLocaleString()} kept</span>
            <span className="ml-4 text-muted">{counts.rejected.toLocaleString()} rejected</span>
          </p>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2">
          {IS_HOSTED && (
            <div role="group" aria-label="Use" className="flex flex-wrap gap-2">
              {TIERS.map(({ value, label }) => (
                <button key={value} type="button" className="pill" aria-pressed={filters.tier === value} onClick={() => change({ tier: filters.tier === value ? undefined : value })}>
                  {label}
                </button>
              ))}
            </div>
          )}
          <div role="group" aria-label="License" className="flex flex-wrap gap-2">
            {LICENSES.map((family) => (
              <button key={family} type="button" className="pill" aria-pressed={filters.licenses.includes(family)} onClick={() => change({ licenses: toggle(filters.licenses, family) })}>
                {family}
              </button>
            ))}
          </div>
          <div role="group" aria-label="Passes" className="flex flex-wrap gap-2">
            {PASS_TYPES.map(({ value, label }) => (
              <button key={value} type="button" className="pill" aria-pressed={filters.passTypes.includes(value)} onClick={() => change({ passTypes: toggle(filters.passTypes, value) })}>
                {label}
              </button>
            ))}
            {!IS_HOSTED && (
              <button type="button" className="pill" aria-pressed={filters.runsHere} onClick={() => change({ runsHere: !filters.runsHere })}>
                Runs fully here
              </button>
            )}
          </div>
          <div role="group" aria-label="Decision" className="flex flex-wrap gap-2">
            {STATUSES.map(({ value, label }) => (
              <button key={value} type="button" className="pill" aria-pressed={filters.status === value} onClick={() => change({ status: value })}>
                {label}
              </button>
            ))}
          </div>
        </div>
      </header>

      <main className="px-5 py-4">
        <div className="mb-4 flex flex-wrap items-center gap-x-5 gap-y-2">
          <p aria-live="polite" className="font-bold">{matchingLabel}</p>
          <p className="text-sm text-muted">Y keeps, N rejects, arrow keys move, Enter opens</p>
          <div className="ml-auto flex flex-wrap items-center gap-3">
            {justKept.length > 0 && (
              <p role="status" className="text-sm">
                Kept {justKept.length.toLocaleString()} more. <button type="button" className="cursor-pointer text-mint underline" onClick={undoKeepAll}>Undo</button>
              </p>
            )}
            {IS_HOSTED && (
              <button type="button" className="button" disabled={counts.kept + counts.rejected === 0} onClick={copyPicks}>
                {hasCopied ? 'Copied' : 'Copy my picks'}
              </button>
            )}
            <button type="button" className="button" disabled={!matching} onClick={keepAllMatching}>Select all matching</button>
          </div>
        </div>
        {problem && (
          <p role="alert" className="mb-4 rounded-lg border border-ember p-4">
            {problem} <button type="button" className="cursor-pointer text-mint underline" onClick={() => setReloadNumber(reloadNumber + 1)}>Try again</button>
          </p>
        )}
        {matching === 0 && (
          <p className="py-16 text-center text-muted">
            No shaders match. <button type="button" className="cursor-pointer text-mint underline" onClick={() => change({ ...NO_FILTERS, tier: undefined })}>Clear search and filters</button>
          </p>
        )}
        <div ref={gridRef} className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,270px),1fr))] gap-4">
          {items.map((shader, index) => (
            <ShaderCard key={shader.id} shader={shader} index={index} onOpen={open} onFocus={rememberFocus} onDecide={decideByClick} />
          ))}
        </div>
        <div ref={endRef} />
      </main>

      {openCard && openIndex !== null && (
        <ShaderModal
          card={openCard}
          onClose={closeModal}
          onDecide={(decision) => decideByClick(openIndex, decision)}
          onMove={(step) => moveTo(openIndex + step)}
        />
      )}
    </>
  )
}
