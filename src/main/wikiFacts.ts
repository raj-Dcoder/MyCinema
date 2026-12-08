import { createRequire } from 'module'
import { fetchTmdbEndScreenContext, type TmdbEndScreenContext } from './tmdb'

const require = createRequire(import.meta.url)
const { fetch } = require('undici')

export interface EndScreenFactsResult {
  facts: string[]
  sourceTitle: string
}

const FACT_CACHE = new Map<string, EndScreenFactsResult | null>()

const WIKI_HEADERS = {
  'User-Agent': 'MyCinema/2.3 (Desktop Media Player; https://github.com/raj-Dcoder/MyCinema)',
  Accept: 'application/json',
}

const SKIP_SECTIONS = new Set([
  'plot',
  'synopsis',
  'story',
  'premise',
  'cast',
  'cast and characters',
  'characters',
  'episodes',
  'episode list',
  'series overview',
  'references',
  'external links',
  'see also',
  'notes',
  'further reading',
  'home media',
  'release',
  'marketing',
  'sequel',
  'sequels',
  'future',
])

const PREFERRED_SECTIONS: { category: 'award' | 'production' | 'legacy'; keywords: string[] }[] = [
  { category: 'award', keywords: ['accolade', 'award', 'honor'] },
  {
    category: 'production',
    keywords: ['production', 'development', 'filming', 'principal photography', 'casting', 'writing', 'visual effects', 'cinematography', 'music', 'soundtrack', 'score', 'inspiration', 'themes'],
  },
  { category: 'legacy', keywords: ['box office', 'legacy', 'cultural impact', 'impact', 'records'] },
]

const DANGLING_START_RX = /^(He|She|They|His|Her|Their|This|That|These|Those|However|Moreover|Additionally|Furthermore|Meanwhile|Later|Subsequently|Nevertheless|Instead|Also|Although|Though|While|Because|Since|As a result|In addition|On the other hand|For instance|For example|Similarly|Elsewhere|There)\b/i

const REWRITE_IT_START_RX = /^It (won|earned|grossed|became|was filmed|was shot|received|broke|set|is regarded|holds|marked|premiered at)\b/

const CRITIC_OR_NOISE_RX = /\b(wrote that|remarked|opined|gave the film|gave the series|stars out of|out of 5|out of 10|rotten tomatoes|metacritic|cinemascore|review aggregator|consensus reads|variety|hollywood reporter|the guardian|new york times|los angeles times|hindustan times|indian express|film companion|roger ebert|indiewire|collider|screen rant|theatrical release|theatrically released|streaming on|digital release|home media|blu-ray|dvd|uhd|satellite rights|cbfc|mpaa|running time|opening weekend)\b/i

const HIGH_SIGNAL_PATTERNS: { category: 'award' | 'production' | 'legacy'; rx: RegExp; weight: number }[] = [
  { category: 'award', rx: /\b(oscar|academy award|emmy|golden globe|bafta|grammy|national film award|filmfare|cannes|sundance|venice film festival|berlin international)\b/i, weight: 6 },
  { category: 'award', rx: /\b(won|awarded|honored)\b.*\b(award|prize|trophy|medal|nomination)\b/i, weight: 4 },
  { category: 'production', rx: /\b(inspired by|based on|adapted from|true story|real-life)\b/i, weight: 5 },
  { category: 'production', rx: /\b(filmed in|filmed on|shot in|shot on|principal photography took place|on location in|practical effects|miniatures|70mm|imax)\b/i, weight: 5 },
  { category: 'production', rx: /\b(improvised|ad-libbed|trained for|learned to|rehearsed|turned down|auditioned|originally titled|originally written|working title)\b/i, weight: 5 },
  { category: 'production', rx: /\b(score|soundtrack)\b.*\b(composed by|recorded|orchestra|synthesizer|hans zimmer|a\. r\. rahman|john williams)\b/i, weight: 4 },
  { category: 'legacy', rx: /\b(first film|first series|first indian|first animated|highest-grossing|most-watched|preserved in the national film registry|cult following|landmark|world record)\b/i, weight: 5 },
  { category: 'legacy', rx: /\b(grossed|earned)\b.*\b(worldwide|box office)\b.*\b(million|billion|crore)\b/i, weight: 4 },
]

function cleanSentence(raw: string): string {
  return raw
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"“])/)
    .map(cleanSentence)
    .filter((s) => s.length >= 55 && s.length <= 210 && !s.includes('==') && !s.endsWith(':') && /[.!?]$/.test(s))
}

function formatMoneyUsd(amount: number): string {
  if (amount >= 1_000_000_000) return `$${(amount / 1_000_000_000).toFixed(2).replace(/\.00$/, '')}B`
  if (amount >= 1_000_000) return `$${Math.round(amount / 1_000_000)}M`
  return `$${amount.toLocaleString('en-US')}`
}

function normalizeAndScoreSentence(
  rawSentence: string,
  sectionName: string,
  mediaNoun: 'film' | 'series'
): { text: string; score: number; category: 'award' | 'production' | 'legacy' } | null {
  let s = rawSentence
  if (CRITIC_OR_NOISE_RX.test(s)) return null
  if ((s.match(/["“”]/g) || []).length >= 2 && /\b(said|wrote|called|described|praised)\b/i.test(s)) return null

  if (REWRITE_IT_START_RX.test(s)) {
    s = s.replace(/^It /, `The ${mediaNoun} `)
  } else if (DANGLING_START_RX.test(s)) {
    return null
  }

  if (!/^[A-Z]/.test(s)) return null

  const lowerSection = sectionName.toLowerCase()
  let sectionCategory: 'award' | 'production' | 'legacy' | null = null
  for (const group of PREFERRED_SECTIONS) {
    if (group.keywords.some((kw) => lowerSection.includes(kw))) {
      sectionCategory = group.category
      break
    }
  }

  let score = sectionCategory ? 3 : 0
  let bestCategory: 'award' | 'production' | 'legacy' = sectionCategory || 'production'

  for (const pat of HIGH_SIGNAL_PATTERNS) {
    if (pat.rx.test(s)) {
      score += pat.weight
      bestCategory = pat.category
    }
  }

  if (score < 6) return null
  if (s.length >= 70 && s.length <= 165) score += 2

  return { text: s, score, category: bestCategory }
}

function extractFactsFromWikiText(extract: string, mediaType: 'movie' | 'series'): string[] {
  const mediaNoun = mediaType === 'series' ? 'series' : 'film'
  const lines = extract.split('\n')
  let currentSection = 'intro'
  const candidates: { text: string; score: number; category: 'award' | 'production' | 'legacy' }[] = []

  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) continue

    const headingMatch = trimmed.match(/^={2,4}\s*(.+?)\s*={2,4}$/)
    if (headingMatch) {
      currentSection = headingMatch[1].trim()
      continue
    }

    const lowerSection = currentSection.toLowerCase()
    if (Array.from(SKIP_SECTIONS).some((s) => lowerSection === s || lowerSection.startsWith(`${s} `))) {
      continue
    }
    if (lowerSection === 'reception' || lowerSection === 'critical reception' || lowerSection === 'critical response') {
      continue
    }

    const sentences = splitSentences(trimmed)
    for (const s of sentences) {
      if (currentSection === 'intro' && /\bis a \d{4}\b/i.test(s)) continue
      const scored = normalizeAndScoreSentence(s, currentSection, mediaNoun)
      if (scored) candidates.push(scored)
    }
  }

  const sorted = candidates.sort((a, b) => b.score - a.score)
  const picked: string[] = []
  const usedCategories = new Set<string>()
  const seenPrefixes = new Set<string>()

  for (const item of sorted) {
    if (usedCategories.has(item.category)) continue
    const prefix = item.text.slice(0, 35).toLowerCase()
    if (seenPrefixes.has(prefix)) continue
    usedCategories.add(item.category)
    seenPrefixes.add(prefix)
    picked.push(item.text)
    if (picked.length >= 3) break
  }

  if (picked.length < 3) {
    for (const item of sorted) {
      const prefix = item.text.slice(0, 35).toLowerCase()
      if (seenPrefixes.has(prefix) || picked.includes(item.text)) continue
      seenPrefixes.add(prefix)
      picked.push(item.text)
      if (picked.length >= 3) break
    }
  }

  return picked
}

async function fetchJsonSafe(url: string): Promise<any | null> {
  try {
    const res = await fetch(url, {
      headers: WIKI_HEADERS,
      signal: AbortSignal.timeout(4500),
    })
    if (!res.ok) return null
    const text = await res.text()
    return JSON.parse(text)
  } catch {
    return null
  }
}

function isVerifiedWikiSearchPage(
  page: any,
  targetTitle: string,
  type: 'movie' | 'series',
  year?: number | null
): boolean {
  const pageTitle = String(page?.title || '')
  const pageTitleLower = pageTitle.toLowerCase()
  const cats = (page?.categories || []).map((c: any) => String(c?.title || '').toLowerCase()).join(' | ')
  const lead = String(page?.extract || '').slice(0, 700)
  const leadLower = lead.toLowerCase()

  if (!pageTitle || !lead) return false
  if (cats.includes('disambiguation') || /may refer to:/i.test(lead)) return false
  if (/^list of /i.test(pageTitleLower)) return false
  if (/\((soundtrack|album|book|novel|video game|ep|song|franchise)\)/i.test(pageTitleLower)) return false
  if (/\b(soundtrack album|non-fiction book|video game)\b/i.test(lead.slice(0, 260))) return false

  const isFilmPage =
    /\bfilms?\b/.test(cats) ||
    /\b(film|movie|documentary)\b/i.test(lead.slice(0, 350))
  const isSeriesPage =
    /\btelevision series\b|\btelevision shows\b|\bweb series\b|\banime\b/.test(cats) ||
    /\b(television series|tv series|miniseries|web series|sitcom|animated series|television program|television drama)\b/i.test(lead.slice(0, 350))

  if (type === 'movie' && !isFilmPage) return false
  if (type === 'series' && !isSeriesPage) return false

  const cleanPageTitle = pageTitle.replace(/\s*\([^)]*\)\s*$/, '').toLowerCase().replace(/[^a-z0-9]/g, '')
  const cleanTarget = targetTitle.toLowerCase().replace(/[^a-z0-9]/g, '')
  if (!cleanPageTitle || !cleanTarget) return false
  if (!cleanPageTitle.includes(cleanTarget) && !cleanTarget.includes(cleanPageTitle)) return false

  if (year) {
    const validYears = [String(year), String(year - 1), String(year + 1)]
    if (!validYears.some((y) => pageTitle.includes(y) || leadLower.includes(y))) {
      return false
    }
  }

  return true
}

async function resolveExactWikiTitleFromWikidata(wikidataId: string): Promise<string | null> {
  const url = `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${encodeURIComponent(wikidataId)}&props=sitelinks&format=json`
  const data = await fetchJsonSafe(url)
  return data?.entities?.[wikidataId]?.sitelinks?.enwiki?.title || null
}

async function resolveVerifiedWikiTitleBySearch(
  title: string,
  type: 'movie' | 'series',
  year?: number | null
): Promise<string | null> {
  const hint = type === 'series' ? 'TV series' : 'film'
  const queries = [
    [title, year ? String(year) : '', hint].filter(Boolean).join(' '),
    `${title} ${hint}`,
  ]

  for (const q of queries) {
    const url =
      `https://en.wikipedia.org/w/api.php?action=query&generator=search` +
      `&gsrsearch=${encodeURIComponent(q)}&gsrlimit=5` +
      `&prop=extracts|categories&exlimit=5&exintro=1&cllimit=20&explaintext=1&redirects=1&format=json`
    const data = await fetchJsonSafe(url)
    const pages: any[] = Object.values(data?.query?.pages || {}).sort(
      (a: any, b: any) => (a.index ?? 99) - (b.index ?? 99)
    )
    const verified = pages.find((p) => isVerifiedWikiSearchPage(p, title, type, year))
    if (verified?.title) return verified.title
  }
  return null
}

function buildTmdbVerifiedFact(ctx: TmdbEndScreenContext | null): string | null {
  if (!ctx) return null
  if (ctx.budget >= 1_000_000 && ctx.revenue >= 1_000_000) {
    const ratio = ctx.revenue / ctx.budget
    if (ratio >= 2.5) {
      return `Made on a ${formatMoneyUsd(ctx.budget)} budget, it grossed ${formatMoneyUsd(ctx.revenue)} worldwide — over ${ratio.toFixed(1).replace(/\.0$/, '')}x its production cost.`
    }
    return `Produced on a ${formatMoneyUsd(ctx.budget)} budget, it went on to earn ${formatMoneyUsd(ctx.revenue)} worldwide at the box office.`
  }
  return null
}

export async function fetchEndScreenFacts(params: {
  title: string
  type: 'movie' | 'series'
  year?: number | null
  tmdbId?: number | null
}): Promise<EndScreenFactsResult | null> {
  const rawTitle = (params.title || '').trim()
  if (!rawTitle && !params.tmdbId) return null

  const cacheKey = `${params.type}:${params.tmdbId || 0}:${rawTitle.toLowerCase()}:${params.year || ''}`
  if (FACT_CACHE.has(cacheKey)) {
    return FACT_CACHE.get(cacheKey) || null
  }

  const tmdbCtx = params.tmdbId
    ? await fetchTmdbEndScreenContext(params.tmdbId, params.type)
    : null

  const searchTitle = tmdbCtx?.title || rawTitle
  const searchYear = tmdbCtx?.year || params.year || null

  let exactWikiTitle: string | null = null
  if (tmdbCtx?.wikidataId) {
    exactWikiTitle = await resolveExactWikiTitleFromWikidata(tmdbCtx.wikidataId)
  }
  if (!exactWikiTitle && searchTitle) {
    exactWikiTitle = await resolveVerifiedWikiTitleBySearch(searchTitle, params.type, searchYear)
  }

  const finalFacts: string[] = []
  let resolvedSourceTitle = exactWikiTitle || ''

  if (exactWikiTitle) {
    const extractUrl = `https://en.wikipedia.org/w/api.php?action=query&prop=extracts&explaintext=1&exsectionformat=wiki&redirects=1&titles=${encodeURIComponent(exactWikiTitle)}&format=json`
    const extractData = await fetchJsonSafe(extractUrl)
    const pageObj: any = Object.values(extractData?.query?.pages || {})[0]
    const extractText = typeof pageObj?.extract === 'string' ? pageObj.extract : ''
    if (extractText) {
      resolvedSourceTitle = pageObj?.title || exactWikiTitle
      finalFacts.push(...extractFactsFromWikiText(extractText, params.type))
    }
  }

  const tmdbBoxOfficeFact = buildTmdbVerifiedFact(tmdbCtx)
  if (tmdbBoxOfficeFact && !finalFacts.some((f) => /\b(budget|grossed|box office)\b/i.test(f))) {
    if (finalFacts.length >= 3) {
      finalFacts[2] = tmdbBoxOfficeFact
    } else {
      finalFacts.push(tmdbBoxOfficeFact)
    }
  }

  if (finalFacts.length === 0) {
    FACT_CACHE.set(cacheKey, null)
    return null
  }

  const result: EndScreenFactsResult = {
    facts: finalFacts.slice(0, 3),
    sourceTitle: resolvedSourceTitle || searchTitle,
  }
  FACT_CACHE.set(cacheKey, result)
  return result
}
