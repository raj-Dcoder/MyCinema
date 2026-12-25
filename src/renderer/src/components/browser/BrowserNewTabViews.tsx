import React, { useEffect, useMemo, useState } from 'react'
import {
  Compass,
  Film,
  Globe,
  LayoutGrid,
  Plus,
  RefreshCw,
  Search,
  Subtitles,
  Tv,
  X
} from 'lucide-react'
import type {
  BrowserHistoryEntry,
  BrowserHomeLayout,
  BrowserShortcut
} from '../../../../shared/browserTypes'
import hdHub4uLogo from '../../assets/site-logos/hdhub4u.webp'
import katMovieHdLogo from '../../assets/site-logos/katmoviehd.jpg'
import movies4uLogo from '../../assets/site-logos/movies4u.webp'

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
  movies4u: movies4uLogo
}

const LAYOUT_OPTIONS: Array<{ id: BrowserHomeLayout; label: string; title: string }> = [
  { id: 'linear', label: 'Linear', title: 'Linear Studio Minimal (Default)' },
  { id: 'editorial', label: 'Editorial', title: 'Editorial Cinema Spotlight' },
  { id: 'frosted', label: 'Frosted', title: 'Frosted Daylight Studio' }
]

type LinearTarget = 'google' | 'hdmovies' | 'moctale' | 'letterboxd'
type FrostedScope = 'all' | 'movies' | 'series' | 'subtitles'

interface BrowserNewTabViewsProps {
  layout: BrowserHomeLayout
  isLight: boolean
  query: string
  onQueryChange: (q: string) => void
  onNavigate: (input: string) => void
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
  onOpenHistoryDrawer: () => void
  onChangeLayout: (layout: BrowserHomeLayout) => void
}

function buildMoctaleSearchUrl(q: string): string {
  const slug = q
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return slug ? `https://www.moctale.in/content/${slug}` : 'https://www.moctale.in/'
}

function formatRelativeVisit(ts: number): string {
  const diffMin = Math.max(0, Math.floor((Date.now() - ts) / 60000))
  if (diffMin < 1) return 'Just now'
  if (diffMin < 60) return `${diffMin}m ago`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return `${diffHr}h ago`
  return `${Math.floor(diffHr / 24)}d ago`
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
  layout,
  isLight,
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
  onOpenHistoryDrawer,
  onChangeLayout
}) => {
  const [linearTarget, setLinearTarget] = useState<LinearTarget>('google')
  const [frostedScope, setFrostedScope] = useState<FrostedScope>('all')
  const [addingShortcut, setAddingShortcut] = useState(false)
  const [shortcutTitle, setShortcutTitle] = useState('')
  const [shortcutUrl, setShortcutUrl] = useState('')

  const muted = isLight ? 'text-slate-500' : 'text-white/50'
  const glassCard = isLight
    ? 'bg-white/85 border-slate-200/90 hover:border-slate-300 shadow-[0_6px_24px_rgba(15,23,42,0.05)]'
    : 'bg-white/[0.035] border-white/[0.08] hover:bg-white/[0.06] hover:border-white/20'

  const submitWithTarget = (rawQuery: string, target: LinearTarget) => {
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
      onNavigate(buildMoctaleSearchUrl(trimmed))
      onQueryChange('')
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

  const submitFrosted = (rawQuery: string) => {
    const trimmed = rawQuery.trim()
    if (!trimmed) return
    if (frostedScope === 'movies') {
      onNavigate(`https://www.themoviedb.org/search/movie?query=${encodeURIComponent(trimmed)}`)
    } else if (frostedScope === 'series') {
      onNavigate(`https://www.themoviedb.org/search/tv?query=${encodeURIComponent(trimmed)}`)
    } else if (frostedScope === 'subtitles') {
      onNavigate(`https://www.opensubtitles.com/en/search-all/q-${encodeURIComponent(trimmed)}`)
    } else {
      onNavigate(trimmed)
    }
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

  const renderLayoutSwitcher = () => (
    <div
      className={`inline-flex items-center gap-0.5 p-1 rounded-xl border backdrop-blur-md ${
        isLight
          ? 'bg-white/90 border-slate-200 shadow-sm'
          : 'bg-white/[0.04] border-white/10'
      }`}
    >
      <LayoutGrid size={12} className={`mx-1.5 ${muted}`} />
      {LAYOUT_OPTIONS.map(opt => {
        const active = layout === opt.id
        return (
          <button
            key={opt.id}
            type="button"
            title={opt.title}
            onClick={() => onChangeLayout(opt.id)}
            className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all ${
              active
                ? isLight
                  ? 'bg-slate-900 text-white shadow-sm'
                  : 'bg-white/15 text-white shadow-sm'
                : isLight
                  ? 'text-slate-500 hover:text-slate-900 hover:bg-slate-100'
                  : 'text-white/50 hover:text-white hover:bg-white/[0.06]'
            }`}
          >
            {opt.label}
          </button>
        )
      })}
    </div>
  )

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
  // CONCEPT B (DEFAULT): LINEAR STUDIO MINIMAL
  // ═══════════════════════════════════════════════════════════════════════════
  if (layout === 'linear') {
    const linearTargets: Array<{ id: LinearTarget; label: string }> = [
      { id: 'google', label: 'Google' },
      { id: 'hdmovies', label: 'HDHub4u' },
      { id: 'moctale', label: 'Moctale' },
      { id: 'letterboxd', label: 'Letterboxd' }
    ]

    return (
      <div
        className={`relative min-h-full flex flex-col justify-between px-8 py-6 select-text ${
          isLight ? 'bg-[#F8FAFC] text-slate-900' : 'bg-[#080A0F] text-white'
        }`}
      >
        {/* Subtle architectural hairline grid */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0"
          style={{
            backgroundImage: isLight
              ? 'linear-gradient(to right, rgba(15,23,42,0.04) 1px, transparent 1px), linear-gradient(to bottom, rgba(15,23,42,0.04) 1px, transparent 1px)'
              : 'linear-gradient(to right, rgba(255,255,255,0.035) 1px, transparent 1px), linear-gradient(to bottom, rgba(255,255,255,0.035) 1px, transparent 1px)',
            backgroundSize: '42px 42px',
            maskImage: 'radial-gradient(ellipse 75% 65% at 50% 42%, black 20%, transparent 100%)',
            WebkitMaskImage: 'radial-gradient(ellipse 75% 65% at 50% 42%, black 20%, transparent 100%)'
          }}
        />

        {/* Top bar: Layout Switcher */}
        <div className="relative z-10 flex items-center justify-end">
          {renderLayoutSwitcher()}
        </div>

        {/* Centerpiece Command Block */}
        <div className="relative z-10 max-w-3xl w-full mx-auto my-auto py-8 space-y-7">
          <div className="text-center space-y-3">
            <span
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full border text-[10px] font-black uppercase tracking-[0.2em] ${
                isLight
                  ? 'bg-white border-slate-200 text-slate-500 shadow-sm'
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
              submitWithTarget(query, linearTarget)
            }}
            className={`flex flex-wrap sm:flex-nowrap items-center gap-2 p-1.5 pl-4 rounded-2xl border transition-all focus-within:border-primary/60 focus-within:ring-2 focus-within:ring-primary/15 ${
              isLight
                ? 'bg-white border-slate-200 shadow-[0_12px_32px_rgba(15,23,42,0.06)]'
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
                      if (query.trim()) submitWithTarget(query, t.id)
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
                  title={site.domain ? `${site.name} (${site.domain})` : `Open ${site.name}`}
                  className={`group flex items-center gap-2.5 h-9 px-3 rounded-full border cursor-pointer transition-all ${glassCard} ${
                    busy ? 'opacity-70 pointer-events-none' : ''
                  }`}
                >
                  {logo ? (
                    <img src={logo} alt={site.name} className="h-4 w-4 rounded object-contain shrink-0" />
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

        {/* Whisper-quiet bottom Recent strip */}
        <div className="relative z-10 max-w-4xl w-full mx-auto pt-2 flex flex-wrap items-center justify-center gap-2 min-h-[32px]">
          {history.length > 0 && (
            <>
              <span className={`text-[10px] font-bold uppercase tracking-wider mr-1 ${muted}`}>Recent</span>
              {history.slice(0, 4).map(item => (
                <button
                  key={item.url}
                  type="button"
                  onClick={() => onOpenUrlInNewTab(item.url, item.title)}
                  className={`flex items-center gap-1.5 h-7 px-3 rounded-full border text-[11px] font-medium max-w-[190px] transition-colors ${glassCard}`}
                >
                  <SiteLogoIcon url={item.url} title={item.title} favicon={item.favicon} isLight={isLight} size="xs" />
                  <span className="truncate">{item.title}</span>
                </button>
              ))}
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

  // ═══════════════════════════════════════════════════════════════════════════
  // CONCEPT A: EDITORIAL CINEMA SPOTLIGHT
  // ═══════════════════════════════════════════════════════════════════════════
  if (layout === 'editorial') {
    const latestHistory = history[0] || null
    return (
      <div
        className={`min-h-full px-8 py-6 select-text ${
          isLight ? 'bg-[#F5F7FA] text-slate-900' : 'bg-[#0B0D13] text-white'
        }`}
      >
        <div className="max-w-5xl mx-auto space-y-6">
          <div className="flex items-center justify-between">
            <span className={`text-[10px] font-black uppercase tracking-[0.2em] ${muted}`}>
              Editorial Workspace
            </span>
            {renderLayoutSwitcher()}
          </div>

          {/* Spotlight Hero Card */}
          <div
            className={`relative overflow-hidden rounded-3xl border p-7 sm:p-8 space-y-5 ${
              isLight
                ? 'bg-gradient-to-br from-white via-slate-50 to-sky-50/70 border-slate-200 shadow-[0_14px_40px_rgba(15,23,42,0.06)]'
                : 'bg-gradient-to-br from-[#161B28] via-[#111520] to-[#0D1018] border-white/10 shadow-[0_24px_60px_rgba(0,0,0,0.45)]'
            }`}
          >
            <div className="space-y-1.5">
              <h1 className="text-2xl sm:text-3xl font-black tracking-tight">
                Discover, Review & Stream
              </h1>
              <p className={`text-xs ${muted}`}>
                Jump straight to web reviews, subtitles, or verified mirror portals without leaving MyCinema.
              </p>
            </div>

            <form
              onSubmit={e => {
                e.preventDefault()
                if (query.trim()) {
                  onNavigate(query.trim())
                  onQueryChange('')
                }
              }}
              className={`flex items-center gap-3 h-12 px-4 rounded-2xl border max-w-2xl transition-all focus-within:border-primary/60 ${
                isLight ? 'bg-white border-slate-200' : 'bg-black/30 border-white/12'
              }`}
            >
              <Search size={16} className={muted} />
              <input
                type="text"
                value={query}
                onChange={e => onQueryChange(e.target.value)}
                placeholder="Search films, reviews, or portals..."
                className="flex-1 bg-transparent text-sm outline-none"
              />
              <button
                type="submit"
                className="px-4 py-1.5 rounded-xl bg-primary text-white text-xs font-bold hover:brightness-110"
              >
                Go
              </button>
            </form>

            {/* Quick Intent Chips */}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  if (query.trim()) {
                    onNavigate(query.trim())
                    onQueryChange('')
                  } else {
                    onNavigate('https://www.google.com/')
                  }
                }}
                className={`h-8 px-3.5 rounded-full border text-[11px] font-bold transition-colors ${glassCard}`}
              >
                Search Web
              </button>
              <button
                type="button"
                onClick={() => {
                  if (query.trim()) {
                    onNavigate(`https://letterboxd.com/search/films/${encodeURIComponent(query.trim())}/`)
                    onQueryChange('')
                  } else {
                    onNavigate('https://letterboxd.com/')
                  }
                }}
                className={`h-8 px-3.5 rounded-full border text-[11px] font-bold transition-colors ${glassCard}`}
              >
                Check Reviews
              </button>
              <button
                type="button"
                onClick={() => {
                  const firstSite = downloadSites[0]
                  if (firstSite) onOpenDownloadSite(firstSite)
                }}
                className={`h-8 px-3.5 rounded-full border text-[11px] font-bold transition-colors ${glassCard}`}
              >
                Find Mirrors
              </button>
            </div>
          </div>

          {/* 2-Column Asymmetric Bento Grid */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Left Column: Stacked Download Portals */}
            <section className="lg:col-span-6 space-y-3">
              <h2 className={`text-[11px] font-black uppercase tracking-[0.18em] ${muted}`}>
                Download Portals
              </h2>
              <div className="space-y-3">
                {downloadSites.map(site => {
                  const logo = SITE_LOGOS[site.id]
                  const busy = resolvingSiteId === site.id
                  const live = Boolean(site.domain && !site.stale)
                  return (
                    <div
                      key={site.id}
                      onClick={() => onOpenDownloadSite(site)}
                      className={`group flex items-center justify-between gap-4 p-4 rounded-2xl border cursor-pointer transition-all ${glassCard} ${
                        busy ? 'opacity-70 pointer-events-none' : ''
                      }`}
                    >
                      <div className="flex items-center gap-3.5 min-w-0">
                        <div
                          className={`h-11 w-14 rounded-xl border flex items-center justify-center p-1.5 shrink-0 ${
                            isLight ? 'bg-slate-100 border-slate-200' : 'bg-black/30 border-white/10'
                          }`}
                        >
                          {logo ? (
                            <img src={logo} alt={site.name} className="max-h-7 w-auto object-contain rounded" />
                          ) : (
                            <span className="text-xs font-black">{site.shortLabel}</span>
                          )}
                        </div>
                        <div className="min-w-0">
                          <p className="text-sm font-bold truncate">{site.name}</p>
                          <div className="flex items-center gap-1.5 mt-0.5">
                            <span
                              className={`truncate text-[11px] ${muted}`}
                            >
                              {site.domain ? site.domain.replace(/^https?:\/\//, '') : 'Auto-resolving mirror'}
                            </span>
                            <span
                              className={`h-2 w-2 rounded-full shrink-0 ${
                                live ? 'bg-emerald-400' : 'bg-amber-400'
                              }`}
                            />
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={e => onRefreshDownloadSite(e, site.id)}
                        title="Refresh live mirror"
                        className="p-2 rounded-xl hover:bg-white/10 opacity-50 group-hover:opacity-100 transition-opacity shrink-0"
                      >
                        <RefreshCw size={14} className={busy ? 'animate-spin' : ''} />
                      </button>
                    </div>
                  )
                })}
              </div>
            </section>

            {/* Right Column: 3x2 Cinema Portals + Continue Browsing */}
            <section className="lg:col-span-6 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className={`text-[11px] font-black uppercase tracking-[0.18em] ${muted}`}>
                  Cinema Portals
                </h2>
                <button
                  type="button"
                  onClick={() => setAddingShortcut(prev => !prev)}
                  className="flex items-center gap-1 text-[11px] font-bold text-primary hover:underline"
                >
                  <Plus size={12} />
                  <span>Add</span>
                </button>
              </div>

              {renderAddShortcutForm()}

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                {shortcuts.map(sc => (
                  <div
                    key={sc.id}
                    onClick={() => onNavigate(sc.url)}
                    className={`group relative flex flex-col items-center justify-center gap-2 p-4 rounded-2xl border cursor-pointer transition-all ${glassCard}`}
                  >
                    {!sc.isBuiltin && (
                      <button
                        type="button"
                        onClick={e => {
                          e.stopPropagation()
                          onRemoveShortcut(sc.id)
                        }}
                        className="absolute top-1.5 right-1.5 p-0.5 rounded opacity-0 group-hover:opacity-100 hover:bg-red-500/20 text-red-400"
                      >
                        <X size={10} />
                      </button>
                    )}
                    <PortalGlyph shortcut={sc} compact isLight={isLight} />
                    <span className="text-xs font-bold truncate w-full text-center">{sc.title}</span>
                  </div>
                ))}
              </div>

              {/* Continue Browsing Mini-Card */}
              {latestHistory && (
                <div
                  onClick={() => onOpenUrlInNewTab(latestHistory.url, latestHistory.title)}
                  className={`flex items-center justify-between gap-3 p-3.5 rounded-2xl border cursor-pointer transition-all ${glassCard}`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <SiteLogoIcon
                      url={latestHistory.url}
                      title={latestHistory.title}
                      favicon={latestHistory.favicon}
                      isLight={isLight}
                      size="sm"
                    />
                    <div className="min-w-0">
                      <p className={`text-[10px] font-bold uppercase tracking-wider ${muted}`}>
                        Continue Browsing · {formatRelativeVisit(latestHistory.visitedAt)}
                      </p>
                      <p className="text-xs font-bold truncate">{latestHistory.title}</p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={e => {
                      e.stopPropagation()
                      onOpenHistoryDrawer()
                    }}
                    className="text-[11px] font-bold text-primary hover:underline shrink-0"
                  >
                    History
                  </button>
                </div>
              )}
            </section>
          </div>
        </div>
      </div>
    )
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // CONCEPT C: FROSTED DAYLIGHT / ADAPTIVE GLASS STUDIO
  // ═══════════════════════════════════════════════════════════════════════════
  const frostedScopes: Array<{ id: FrostedScope; label: string; icon: React.ReactNode }> = [
    { id: 'all', label: 'All', icon: <Globe size={11} /> },
    { id: 'movies', label: 'Movies', icon: <Film size={11} /> },
    { id: 'series', label: 'TV Shows', icon: <Tv size={11} /> },
    { id: 'subtitles', label: 'Subtitles', icon: <Subtitles size={11} /> }
  ]

  return (
    <div
      className={`relative min-h-full px-8 py-6 overflow-hidden select-text ${
        isLight ? 'bg-[#F6F8FB] text-slate-900' : 'bg-[#090C12] text-white'
      }`}
    >
      {/* Diffused Warm-Crimson & Sky Ambient Mesh */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-24 left-1/2 -translate-x-1/2 w-[780px] h-[360px] rounded-full blur-[90px] opacity-60"
        style={{
          background: isLight
            ? 'radial-gradient(circle at 30% 40%, rgba(244,63,94,0.16), transparent 60%), radial-gradient(circle at 75% 50%, rgba(56,189,248,0.18), transparent 60%)'
            : 'radial-gradient(circle at 30% 40%, rgba(229,9,20,0.18), transparent 60%), radial-gradient(circle at 75% 50%, rgba(56,189,248,0.16), transparent 60%)'
        }}
      />

      <div className="relative z-10 max-w-5xl mx-auto space-y-8">
        <div className="flex items-center justify-end">
          {renderLayoutSwitcher()}
        </div>

        {/* Elevated Frosted Search Card */}
        <div
          className={`max-w-2xl mx-auto rounded-3xl border p-7 text-center space-y-4 backdrop-blur-xl ${
            isLight
              ? 'bg-white/90 border-slate-200/90 shadow-[0_20px_50px_rgba(15,23,42,0.08)]'
              : 'bg-[#121723]/85 border-white/12 shadow-[0_24px_60px_rgba(0,0,0,0.5)]'
          }`}
        >
          <div className="space-y-1">
            <h1 className="text-2xl sm:text-3xl font-black tracking-tight">Explore Cinema</h1>
            <p className={`text-xs ${muted}`}>
              Search movies, shows, subtitles, and streaming portals
            </p>
          </div>

          <form
            onSubmit={e => {
              e.preventDefault()
              submitFrosted(query)
            }}
            className={`flex items-center gap-2 h-11 pl-4 pr-1.5 rounded-2xl border transition-all focus-within:border-primary/60 ${
              isLight ? 'bg-slate-50 border-slate-200' : 'bg-black/30 border-white/12'
            }`}
          >
            <Search size={15} className={muted} />
            <input
              type="text"
              value={query}
              onChange={e => onQueryChange(e.target.value)}
              placeholder="Search titles, actors, subtitles, or URLs..."
              className="flex-1 bg-transparent text-sm outline-none"
            />
            <button
              type="submit"
              className="flex items-center gap-1.5 h-8 px-4 rounded-xl bg-primary text-white text-xs font-bold hover:brightness-110 transition-all shrink-0"
            >
              <Search size={12} />
              <span>Search</span>
            </button>
          </form>

          {/* Scope Chips */}
          <div className="flex flex-wrap items-center justify-center gap-2 pt-0.5">
            {frostedScopes.map(sc => {
              const active = frostedScope === sc.id
              return (
                <button
                  key={sc.id}
                  type="button"
                  onClick={() => setFrostedScope(sc.id)}
                  className={`flex items-center gap-1.5 h-7 px-3 rounded-full border text-[11px] font-bold transition-all ${
                    active
                      ? 'bg-primary/15 border-primary/40 text-primary'
                      : isLight
                        ? 'bg-white border-slate-200 text-slate-500 hover:text-slate-900'
                        : 'bg-white/[0.04] border-white/10 text-white/55 hover:text-white'
                  }`}
                >
                  {sc.icon}
                  <span>{sc.label}</span>
                </button>
              )
            })}
          </div>
        </div>

        {/* Download Portals (3-Column Elevated Cards) */}
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-black tracking-tight">Download Portals</h2>
            <span className={`text-[11px] font-medium ${muted}`}>Auto-resolved live mirrors</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
            {downloadSites.map(site => {
              const logo = SITE_LOGOS[site.id]
              const busy = resolvingSiteId === site.id
              const live = Boolean(site.domain && !site.stale)
              return (
                <div
                  key={site.id}
                  onClick={() => onOpenDownloadSite(site)}
                  className={`group flex items-center justify-between gap-3 p-4 rounded-2xl border cursor-pointer backdrop-blur-md transition-all hover:-translate-y-0.5 ${glassCard} ${
                    busy ? 'opacity-70 pointer-events-none' : ''
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className={`h-10 w-12 rounded-xl border flex items-center justify-center p-1 shrink-0 ${
                        isLight ? 'bg-slate-50 border-slate-200' : 'bg-black/30 border-white/10'
                      }`}
                    >
                      {logo ? (
                        <img src={logo} alt={site.name} className="max-h-6 w-auto object-contain rounded" />
                      ) : (
                        <span className="text-xs font-black">{site.shortLabel}</span>
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <p className="text-xs font-bold truncate">{site.name}</p>
                        <span className={`h-2 w-2 rounded-full shrink-0 ${live ? 'bg-emerald-400' : 'bg-amber-400'}`} />
                      </div>
                      <p className={`text-[10px] truncate mt-0.5 ${muted}`}>
                        {site.domain ? site.domain.replace(/^https?:\/\//, '') : 'Resolving mirror'}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={e => onRefreshDownloadSite(e, site.id)}
                    title="Refresh live mirror"
                    className="p-2 rounded-xl opacity-50 group-hover:opacity-100 hover:bg-white/10 transition-all shrink-0"
                  >
                    <RefreshCw size={12} className={busy ? 'animate-spin' : ''} />
                  </button>
                </div>
              )
            })}
          </div>
        </section>

        {/* Squircle Cinema Portals */}
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-black tracking-tight">Cinema Portals</h2>
            <button
              type="button"
              onClick={() => setAddingShortcut(prev => !prev)}
              className="flex items-center gap-1 text-[11px] font-bold text-primary hover:underline"
            >
              <Plus size={12} />
              <span>Add Shortcut</span>
            </button>
          </div>
          {renderAddShortcutForm()}
          <div className="grid grid-cols-3 sm:grid-cols-6 gap-3">
            {shortcuts.map(sc => (
              <div
                key={sc.id}
                onClick={() => onNavigate(sc.url)}
                className={`group relative flex flex-col items-center justify-center gap-2 p-4 rounded-2xl border cursor-pointer backdrop-blur-md transition-all hover:-translate-y-0.5 ${glassCard}`}
              >
                {!sc.isBuiltin && (
                  <button
                    type="button"
                    onClick={e => {
                      e.stopPropagation()
                      onRemoveShortcut(sc.id)
                    }}
                    className="absolute top-1.5 right-1.5 p-0.5 rounded opacity-0 group-hover:opacity-100 hover:bg-red-500/20 text-red-400"
                  >
                    <X size={10} />
                  </button>
                )}
                <PortalGlyph shortcut={sc} isLight={isLight} />
                <span className="text-xs font-bold truncate w-full text-center">{sc.title}</span>
              </div>
            ))}
          </div>
        </section>

        {/* Recent Pages (2-Column Clean List) */}
        {history.length > 0 && (
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-black tracking-tight">Recent Pages</h2>
              <button
                type="button"
                onClick={onClearHistory}
                className={`text-[11px] font-semibold hover:underline ${muted}`}
              >
                Clear
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {history.slice(0, 6).map(item => (
                <button
                  key={item.url}
                  type="button"
                  onClick={() => onOpenUrlInNewTab(item.url, item.title)}
                  className={`flex items-center justify-between gap-3 p-3 rounded-2xl border text-left transition-all ${glassCard}`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <SiteLogoIcon url={item.url} title={item.title} favicon={item.favicon} isLight={isLight} size="sm" />
                    <div className="min-w-0">
                      <p className="text-xs font-bold truncate">{item.title}</p>
                      <p className={`text-[10px] truncate ${muted}`}>{item.url}</p>
                    </div>
                  </div>
                  <span className={`text-[10px] shrink-0 ${muted}`}>
                    {formatRelativeVisit(item.visitedAt)}
                  </span>
                </button>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  )
}
