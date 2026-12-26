import React, { useEffect, useMemo, useState } from 'react'
import {
  Compass,
  Plus,
  RefreshCw,
  Search,
  X
} from 'lucide-react'
import type {
  BrowserHistoryEntry,
  BrowserShortcut
} from '../../../../shared/browserTypes'
import hdHub4uLogo from '../../assets/site-logos/hdhub4u.webp'
import katMovieHdLogo from '../../assets/site-logos/katmoviehd.jpg'
import movies4uLogo from '../../assets/site-logos/movies4u.webp'
import hdPlay4uLogo from '../../assets/site-logos/hdplay4u.png'

export interface DownloadPortalCardInfo {
  id: string
  name: string
  shortLabel: string
  portalUrl: string
  accent: string
  domain: string | null
  updatedAt: string | null
  manual: boolean
  stale: boolean
}

const SITE_LOGOS: Record<string, string> = {
  hdmovies: hdHub4uLogo,
  catmovies: katMovieHdLogo,
  movies4u: movies4uLogo,
  hdplay4u: hdPlay4uLogo
}

type LinearTarget = 'google' | 'hdmovies' | 'moctale' | 'letterboxd'

interface BrowserNewTabViewsProps {
  isLight: boolean
  ambientActive?: boolean
  query: string
  onQueryChange: (q: string) => void
  onNavigate: (input: string, opts?: { autoSearch?: string; mediaContext?: any }) => void
  onOpenUrlInNewTab: (url: string, title?: string) => void
  downloadSites: DownloadPortalCardInfo[]
  resolvingSiteId: string | null
  onOpenDownloadSite: (site: DownloadPortalCardInfo, overrideQuery?: string) => void
  onRefreshDownloadSite: (e: React.MouseEvent, siteId: string) => void
  shortcuts: BrowserShortcut[]
  onAddShortcut: (title: string, url: string) => Promise<boolean>
  onRemoveShortcut: (id: string) => void
  history: BrowserHistoryEntry[]
  onClearHistory: () => void
  onOpenHistoryDrawer?: () => void
}

function slugifyMoctale(text: string): string {
  return text
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

async function resolveMoctaleTarget(rawQuery: string): Promise<{ url: string; autoSearch?: string; title?: string }> {
  const trimmed = rawQuery.trim()
  if (!trimmed) return { url: 'https://www.moctale.in/' }

  // 1. User already typed a 4-digit year (e.g. "King 2026" or "King (2026)")
  const yearMatch = trimmed.match(/\b(19\d{2}|20\d{2})\b/)
  if (yearMatch) {
    const year = yearMatch[1]
    const cleanTitle = trimmed.replace(yearMatch[0], '').replace(/[()]/g, ' ').trim()
    const slug = slugifyMoctale(cleanTitle || trimmed)
    if (slug) {
      return { url: `https://www.moctale.in/content/${slug}-${year}`, title: cleanTitle || trimmed }
    }
  }

  // 2. Resolve exact title + release year via TMDB so /content/<slug>-<year> opens directly
  try {
    const results = await window.api?.searchTMDB?.(trimmed)
    if (Array.isArray(results) && results.length > 0) {
      const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim()
      const qNorm = norm(trimmed)
      const withYear = results.filter((r: any) => {
        const d = String(r.release_date || r.first_air_date || '')
        return /^\d{4}/.test(d) && (r.title || r.name)
      })
      const exactMatches = withYear.filter((r: any) => norm(String(r.title || r.name)) === qNorm)
      const best = exactMatches.length === 1 ? exactMatches[0] : null
      if (best) {
        const bestTitle = String(best.title || best.name)
        const bestYear = String(best.release_date || best.first_air_date).slice(0, 4)
        const slug = slugifyMoctale(bestTitle)
        if (slug && /^\d{4}$/.test(bestYear)) {
          return {
            url: `https://www.moctale.in/content/${slug}-${bestYear}`,
            title: bestTitle
          }
        }
      }
    }
  } catch {}

  // 3. Fallback: open Moctale home and auto-fill the query into its search bar
  return { url: 'https://www.moctale.in/', autoSearch: trimmed, title: trimmed }
}

function getFaviconCandidates(rawUrl: string, savedFavicon?: string | null): string[] {
  const candidates: string[] = []
  if (savedFavicon && /^https?:|^data:/i.test(savedFavicon)) {
    candidates.push(savedFavicon)
  }
  try {
    const parsed = new URL(rawUrl)
    const host = parsed.hostname.toLowerCase()
    const origin = parsed.origin
    if (host) {
      candidates.push(`https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=128`)
      candidates.push(`https://icons.duckduckgo.com/ip3/${encodeURIComponent(host)}.ico`)
      candidates.push(`${origin}/apple-touch-icon.png`)
      candidates.push(`${origin}/favicon.ico`)
    }
  } catch {}
  return Array.from(new Set(candidates))
}

const SiteLogoIcon: React.FC<{
  url: string
  title: string
  favicon?: string | null
  accent?: string
  isLight?: boolean
  size?: 'xs' | 'sm' | 'md'
}> = ({ url, title, favicon, accent, isLight, size = 'md' }) => {
  const candidates = useMemo(() => getFaviconCandidates(url, favicon), [url, favicon])
  const [attemptIdx, setAttemptIdx] = useState(0)

  useEffect(() => {
    setAttemptIdx(0)
  }, [url, favicon])

  const activeSrc = attemptIdx < candidates.length ? candidates[attemptIdx] : null
  const label = (title || 'W').slice(0, 2).toUpperCase()

  const boxClass =
    size === 'xs'
      ? 'h-4 w-4 rounded text-[8px]'
      : size === 'sm'
        ? 'h-8 w-8 rounded-xl text-[11px] p-1.5'
        : 'h-9 w-9 rounded-xl text-xs p-1.5'

  if (activeSrc) {
    return (
      <div
        className={`${boxClass} flex items-center justify-center shrink-0 overflow-hidden ${
          size === 'xs'
            ? ''
            : isLight
              ? 'bg-white border border-slate-200/80 shadow-sm'
              : 'bg-white/[0.08] border border-white/12 shadow-sm'
        }`}
      >
        <img
          src={activeSrc}
          alt={title}
          loading="lazy"
          onError={() => setAttemptIdx(i => i + 1)}
          className="h-full w-full object-contain rounded-sm"
        />
      </div>
    )
  }

  return (
    <div
      className={`${boxClass} flex items-center justify-center font-black text-white shadow-sm shrink-0`}
      style={{ backgroundColor: accent || '#38bdf8' }}
    >
      {label}
    </div>
  )
}

const PortalGlyph: React.FC<{ shortcut: BrowserShortcut; compact?: boolean; isLight?: boolean }> = ({
  shortcut,
  compact,
  isLight
}) => (
  <SiteLogoIcon
    url={shortcut.url}
    title={shortcut.title}
    favicon={shortcut.favicon}
    accent={shortcut.accent}
    isLight={isLight}
    size={compact ? 'sm' : 'md'}
  />
)

export const BrowserNewTabViews: React.FC<BrowserNewTabViewsProps> = ({
  isLight,
  ambientActive = false,
  query,
  onQueryChange,
  onNavigate,
  onOpenUrlInNewTab,
  downloadSites,
  resolvingSiteId,
  onOpenDownloadSite,
  onRefreshDownloadSite,
  shortcuts,
  onAddShortcut,
  onRemoveShortcut,
  history,
  onClearHistory,
  onOpenHistoryDrawer
}) => {
  const [linearTarget, setLinearTarget] = useState<LinearTarget>('google')
  const [resolvingMoctale, setResolvingMoctale] = useState(false)
  const [addingShortcut, setAddingShortcut] = useState(false)
  const [shortcutTitle, setShortcutTitle] = useState('')
  const [shortcutUrl, setShortcutUrl] = useState('')

  const muted = isLight ? 'text-slate-500' : 'text-white/55'
  const glassCard = ambientActive
    ? isLight
      ? 'bg-white/60 backdrop-blur-xl border-slate-200/75 hover:bg-white/80 hover:border-slate-300/90 shadow-[0_6px_24px_rgba(15,23,42,0.06)]'
      : 'bg-white/[0.055] backdrop-blur-xl border-white/[0.12] hover:bg-white/[0.10] hover:border-white/25 shadow-[0_8px_28px_rgba(0,0,0,0.22)]'
    : isLight
      ? 'bg-white/85 border-slate-200/90 hover:border-slate-300 shadow-[0_6px_24px_rgba(15,23,42,0.05)]'
      : 'bg-white/[0.035] border-white/[0.08] hover:bg-white/[0.06] hover:border-white/20'

  const submitWithTarget = async (rawQuery: string, target: LinearTarget) => {
    const trimmed = rawQuery.trim()
    if (!trimmed) {
      if (target === 'hdmovies') {
        const hd = downloadSites.find(s => s.id === 'hdmovies') || downloadSites[0]
        if (hd) onOpenDownloadSite(hd, '')
      } else if (target === 'moctale') {
        onNavigate('https://www.moctale.in/')
      } else if (target === 'letterboxd') {
        onNavigate('https://letterboxd.com/')
      }
      return
    }
    if (target === 'hdmovies') {
      const hd = downloadSites.find(s => s.id === 'hdmovies') || downloadSites[0]
      if (hd) onOpenDownloadSite(hd, trimmed)
      onQueryChange('')
      return
    }
    if (target === 'moctale') {
      if (resolvingMoctale) return
      setResolvingMoctale(true)
      try {
        const resolved = await resolveMoctaleTarget(trimmed)
        onNavigate(resolved.url, {
          autoSearch: resolved.autoSearch,
          mediaContext: resolved.title ? { title: resolved.title } : undefined
        })
        onQueryChange('')
      } finally {
        setResolvingMoctale(false)
      }
      return
    }
    if (target === 'letterboxd') {
      onNavigate(`https://letterboxd.com/search/films/${encodeURIComponent(trimmed)}/`)
      onQueryChange('')
      return
    }
    onNavigate(trimmed)
    onQueryChange('')
  }

  const handleShortcutSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!shortcutUrl.trim()) return
    const ok = await onAddShortcut(shortcutTitle.trim() || shortcutUrl.trim(), shortcutUrl.trim())
    if (ok) {
      setShortcutTitle('')
      setShortcutUrl('')
      setAddingShortcut(false)
    }
  }

  const renderAddShortcutForm = () =>
    addingShortcut ? (
      <form
        onSubmit={e => void handleShortcutSubmit(e)}
        className={`flex flex-wrap items-center gap-2 p-3 rounded-2xl border ${glassCard}`}
      >
        <input
          type="text"
          value={shortcutTitle}
          onChange={e => setShortcutTitle(e.target.value)}
          placeholder="Label (e.g. Rotten Tomatoes)"
          className={`flex-1 min-w-[140px] h-8 px-3 rounded-lg border text-xs outline-none ${
            isLight ? 'bg-slate-50 border-slate-200 text-slate-900' : 'bg-black/30 border-white/10 text-white'
          }`}
        />
        <input
          type="text"
          value={shortcutUrl}
          onChange={e => setShortcutUrl(e.target.value)}
          placeholder="https://www.rottentomatoes.com"
          className={`flex-[2] min-w-[200px] h-8 px-3 rounded-lg border text-xs outline-none ${
            isLight ? 'bg-slate-50 border-slate-200 text-slate-900' : 'bg-black/30 border-white/10 text-white'
          }`}
        />
        <button type="submit" className="h-8 px-3.5 rounded-lg bg-primary text-white text-xs font-bold">
          Pin
        </button>
        <button
          type="button"
          onClick={() => setAddingShortcut(false)}
          className="h-8 w-8 flex items-center justify-center rounded-lg hover:bg-white/10"
        >
          <X size={13} />
        </button>
      </form>
    ) : null

  // ═══════════════════════════════════════════════════════════════════════════
  // LINEAR STUDIO MINIMAL
  // ═══════════════════════════════════════════════════════════════════════════
  const linearTargets: Array<{ id: LinearTarget; label: string }> = [
    { id: 'google', label: 'Google' },
    { id: 'hdmovies', label: 'HDHub4u' },
    { id: 'moctale', label: 'Moctale' },
    { id: 'letterboxd', label: 'Letterboxd' }
  ]

  return (
      <div
        className={`relative min-h-full flex flex-col justify-between px-8 py-6 select-text transition-colors duration-500 ${
          ambientActive
            ? isLight
              ? 'bg-transparent text-slate-900'
              : 'bg-transparent text-white'
            : isLight
              ? 'bg-[#F8FAFC] text-slate-900'
              : 'bg-[#080A0F] text-white'
        }`}
      >
        {/* Subtle architectural hairline grid */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0"
          style={{
            backgroundImage: isLight
              ? ambientActive
                ? 'linear-gradient(to right, rgba(15,23,42,0.028) 1px, transparent 1px), linear-gradient(to bottom, rgba(15,23,42,0.028) 1px, transparent 1px)'
                : 'linear-gradient(to right, rgba(15,23,42,0.04) 1px, transparent 1px), linear-gradient(to bottom, rgba(15,23,42,0.04) 1px, transparent 1px)'
              : ambientActive
                ? 'linear-gradient(to right, rgba(255,255,255,0.028) 1px, transparent 1px), linear-gradient(to bottom, rgba(255,255,255,0.028) 1px, transparent 1px)'
                : 'linear-gradient(to right, rgba(255,255,255,0.035) 1px, transparent 1px), linear-gradient(to bottom, rgba(255,255,255,0.035) 1px, transparent 1px)',
            backgroundSize: '42px 42px',
            maskImage: 'radial-gradient(ellipse 75% 65% at 50% 42%, black 20%, transparent 100%)',
            WebkitMaskImage: 'radial-gradient(ellipse 75% 65% at 50% 42%, black 20%, transparent 100%)'
          }}
        />

        {/* Centerpiece Command Block */}
        <div className="relative z-10 max-w-3xl w-full mx-auto my-auto py-8 space-y-7">
          <div className="text-center space-y-3">
            <span
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full border text-[10px] font-black uppercase tracking-[0.2em] ${
                isLight
                  ? ambientActive
                    ? 'bg-white/60 backdrop-blur-md border-slate-200/80 text-slate-600 shadow-sm'
                    : 'bg-white border-slate-200 text-slate-500 shadow-sm'
                  : ambientActive
                    ? 'bg-white/[0.06] backdrop-blur-md border-white/15 text-white/70'
                    : 'bg-white/[0.04] border-white/10 text-white/55'
              }`}
            >
              <Compass size={11} className="text-primary" />
              MyCinema Web
            </span>
            <h1 className="text-3xl sm:text-4xl font-black tracking-tight">
              Search or jump anywhere
            </h1>
          </div>

          {/* Command Omnibox with Inline Target Switcher */}
          <form
            onSubmit={e => {
              e.preventDefault()
              void submitWithTarget(query, linearTarget)
            }}
            className={`flex flex-wrap sm:flex-nowrap items-center gap-2 p-1.5 pl-4 rounded-2xl border transition-all focus-within:border-primary/60 focus-within:ring-2 focus-within:ring-primary/15 ${
              isLight
                ? ambientActive
                  ? 'bg-white/65 backdrop-blur-2xl border-white/80 shadow-[0_12px_36px_rgba(15,23,42,0.08)]'
                  : 'bg-white border-slate-200 shadow-[0_12px_32px_rgba(15,23,42,0.06)]'
                : ambientActive
                  ? 'bg-[#0b0f1a]/55 backdrop-blur-2xl border-white/15 shadow-[0_18px_44px_rgba(0,0,0,0.38)]'
                  : 'bg-[#0F131C]/95 border-white/12 shadow-[0_18px_40px_rgba(0,0,0,0.45)]'
            }`}
          >
            <Search size={16} className={`${muted} shrink-0`} />
            <input
              type="text"
              value={query}
              onChange={e => onQueryChange(e.target.value)}
              placeholder={
                linearTarget === 'google'
                  ? 'Search movies, shows, or enter any URL...'
                  : linearTarget === 'moctale'
                    ? 'Enter title with year (e.g. King 2026)...'
                    : `Search "${linearTargets.find(t => t.id === linearTarget)?.label}" directly...`
              }
              className="flex-1 min-w-[180px] h-9 bg-transparent text-sm font-medium outline-none"
            />
            <div
              className={`flex items-center gap-0.5 p-1 rounded-xl border shrink-0 ${
                isLight ? 'bg-slate-100 border-slate-200/80' : 'bg-white/[0.04] border-white/[0.07]'
              }`}
            >
              {linearTargets.map(t => {
                const isSel = linearTarget === t.id
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => {
                      setLinearTarget(t.id)
                      if (query.trim()) void submitWithTarget(query, t.id)
                    }}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all ${
                      isSel
                        ? isLight
                          ? 'bg-white text-slate-900 shadow-sm'
                          : 'bg-white/15 text-white shadow-sm'
                        : isLight
                          ? 'text-slate-500 hover:text-slate-900'
                          : 'text-white/45 hover:text-white/85'
                    }`}
                  >
                    {t.label}
                  </button>
                )
              })}
            </div>
          </form>

          {/* Slender Live Download Portal Pills */}
          <div className="flex flex-wrap items-center justify-center gap-2.5">
            {downloadSites.map(site => {
              const logo = SITE_LOGOS[site.id]
              const busy = resolvingSiteId === site.id
              const live = Boolean(site.domain && !site.stale)
              return (
                <div
                  key={site.id}
                  onClick={() => onOpenDownloadSite(site)}
                  title={
                    site.domain
                      ? `${site.name} (${site.domain}) · ${live ? 'Live' : 'Stale mirror'}`
                      : `Open ${site.name}`
                  }
                  className={`group flex items-center gap-2 h-9 px-3 rounded-full border cursor-pointer transition-all ${glassCard} ${
                    busy ? 'opacity-70 pointer-events-none' : ''
                  }`}
                >
                  {logo ? (
                    <span
                      className={`flex h-5 w-5 items-center justify-center rounded-md overflow-hidden shrink-0 ${
                        isLight ? 'bg-slate-100 border border-slate-200/80' : 'bg-white/10 border border-white/10'
                      }`}
                    >
                      <img src={logo} alt={site.name} className="h-full w-full object-contain" />
                    </span>
                  ) : (
                    <span
                      className={`h-2 w-2 rounded-full shrink-0 ${
                        busy
                          ? 'bg-cyan-400 animate-ping'
                          : live
                            ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.6)]'
                            : 'bg-amber-400'
                      }`}
                    />
                  )}
                  <span className="text-xs font-bold">{site.name}</span>
                  <span
                    className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                      busy
                        ? 'bg-cyan-400 animate-ping'
                        : live
                          ? 'bg-emerald-400'
                          : 'bg-amber-400'
                    }`}
                  />
                  <button
                    type="button"
                    onClick={e => onRefreshDownloadSite(e, site.id)}
                    title="Refresh live mirror"
                    className="opacity-40 group-hover:opacity-100 hover:text-primary transition-opacity"
                  >
                    <RefreshCw size={11} className={busy ? 'animate-spin' : ''} />
                  </button>
                </div>
              )
            })}
          </div>

          {/* Minimalist Horizontal Cinema Portals Dock */}
          <div className="space-y-3 pt-1">
            <div className="flex flex-wrap items-center justify-center gap-3">
              {shortcuts.map(sc => (
                <div
                  key={sc.id}
                  onClick={() => onNavigate(sc.url)}
                  className={`group relative flex flex-col items-center justify-center gap-2 w-24 h-[88px] py-3 px-2 rounded-2xl border cursor-pointer transition-all hover:-translate-y-0.5 ${glassCard}`}
                >
                  {!sc.isBuiltin && (
                    <button
                      type="button"
                      onClick={e => {
                        e.stopPropagation()
                        onRemoveShortcut(sc.id)
                      }}
                      className="absolute top-1.5 right-1.5 p-0.5 rounded opacity-0 group-hover:opacity-100 hover:bg-red-500/20 text-red-400 transition-opacity"
                    >
                      <X size={10} />
                    </button>
                  )}
                  <PortalGlyph shortcut={sc} compact isLight={isLight} />
                  <span className="text-[11px] font-bold truncate w-full text-center">{sc.title}</span>
                </div>
              ))}

              <button
                type="button"
                onClick={() => setAddingShortcut(prev => !prev)}
                className={`flex flex-col items-center justify-center gap-2 w-24 h-[88px] py-3 px-2 rounded-2xl border border-dashed transition-all hover:-translate-y-0.5 ${
                  isLight
                    ? 'border-slate-300 text-slate-400 hover:border-slate-400 hover:text-slate-700'
                    : 'border-white/15 text-white/40 hover:border-white/30 hover:text-white'
                }`}
              >
                <div className="h-8 w-8 rounded-xl border border-current/20 flex items-center justify-center">
                  <Plus size={15} />
                </div>
                <span className="text-[11px] font-bold">Add</span>
              </button>
            </div>

            {renderAddShortcutForm()}
          </div>
        </div>

        {/* Whisper-quiet bottom Recent strip (explicitly unboxed) */}
        <div
          style={{ border: 'none', background: 'transparent', boxShadow: 'none' }}
          className="relative z-10 max-w-4xl w-full mx-auto pt-2 flex flex-wrap items-center justify-center gap-2 min-h-[32px]"
        >
          {history.length > 0 && (
            <>
              <span className={`text-[10px] font-bold uppercase tracking-wider mr-1 ${muted}`}>Recent</span>
              {history.slice(0, 4).map(item => (
                <button
                  key={item.url}
                  type="button"
                  onClick={() => onOpenUrlInNewTab(item.url, item.title)}
                  title={item.url}
                  className={`flex items-center gap-1.5 h-7 px-3 rounded-full border text-[11px] font-medium max-w-[190px] transition-colors ${glassCard}`}
                >
                  <SiteLogoIcon url={item.url} title={item.title} favicon={item.favicon} isLight={isLight} size="xs" />
                  <span className="truncate">{item.title}</span>
                </button>
              ))}
              {onOpenHistoryDrawer && (
                <button
                  type="button"
                  onClick={onOpenHistoryDrawer}
                  className={`text-[10px] font-semibold hover:underline ml-1 ${muted}`}
                >
                  All
                </button>
              )}
              <button
                type="button"
                onClick={onClearHistory}
                className={`text-[10px] font-semibold hover:underline ml-1 ${muted}`}
              >
                Clear
              </button>
            </>
          )}
        </div>
      </div>
    )
}
