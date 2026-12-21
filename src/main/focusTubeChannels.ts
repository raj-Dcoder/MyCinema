export interface FtVideoChannel {
  channelId: string
  title: string
  handle?: string | null
  avatarUrl?: string | null
}

export function decodeNumericEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCodePoint(Number.parseInt(dec, 10)))
}

export function decodeEntities(value: string): string {
  return decodeNumericEntities(
    value
      .replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>'),
  )
}

export function unescapeJsString(value: string): string {
  return value
    .replace(/\\u([0-9a-fA-F]{4})/g, (_m, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/\\\//g, '/')
}

export function normalizeAvatarUrl(url: string | null | undefined): string | null {
  if (url === null || url === undefined) return null
  let cleaned = unescapeJsString(String(url)).trim()
  if (!cleaned) return null
  cleaned = decodeEntities(cleaned)
  if (cleaned.startsWith('//')) cleaned = `https:${cleaned}`
  if (!/^https?:\/\//i.test(cleaned)) return null
  return cleaned
}

export function normalizeHandle(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null
  const trimmed = raw.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim()
  if (!trimmed) return null
  const match = trimmed.match(/(?:^|\/|\s)(@[A-Za-z0-9_.-]+)/)
  if (match && !/^@UC[\w-]{21,24}$/i.test(match[1])) {
    return match[1]
  }
  if (trimmed.includes('/')) return null
  const clean = trimmed.replace(/^@+/, '')
  if (!clean || /^UC[\w-]{21,24}$/i.test(clean)) return null
  return `@${clean}`
}

export function pickHandle(html: string): string | null {
  const isBad = (h: string) => !h || /^UC[\w-]{21,24}$/i.test(h)
  const canonical = html.match(/"canonicalBaseUrl":"\/@([^"]+)"/)
  if (canonical && !isBad(canonical[1])) return `@${canonical[1]}`
  const link = html.match(/<link[^>]+rel="canonical"[^>]+href="https:\/\/www\.youtube\.com\/@([^"]+)"/)
  if (link && !isBad(link[1])) return `@${link[1]}`
  const owner = html.match(/"ownerProfileUrl":"https?:\/\/[^\/]+\/@([^"]+)"/)
  if (owner && !isBad(owner[1])) return `@${owner[1]}`
  const vanity = html.match(/"vanityChannelUrl":"https?:\/\/[^\/]+\/@([^"]+)"/)
  if (vanity && !isBad(vanity[1])) return `@${vanity[1]}`
  const urlHandle = html.match(/"url":"\/@([^"]+)"/)
  if (urlHandle && !isBad(urlHandle[1])) return `@${urlHandle[1]}`
  return null
}

export function textFromTextContainer(value: unknown): string | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  if (typeof record.simpleText === 'string' && record.simpleText.trim()) {
    return record.simpleText.trim()
  }
  if (Array.isArray(record.runs)) {
    const joined = record.runs
      .map((run) => (run && typeof run === 'object' && typeof (run as any).text === 'string' ? (run as any).text : ''))
      .join('')
      .trim()
    if (joined) return joined
  }
  return null
}

export function pickBestThumbnail(value: unknown): string | null {
  const thumbs = (value as any)?.thumbnails
  if (!Array.isArray(thumbs) || !thumbs.length) return null
  for (let i = thumbs.length - 1; i >= 0; i -= 1) {
    const url = thumbs[i]?.url
    if (typeof url === 'string' && url) return normalizeAvatarUrl(url)
  }
  return null
}

export function findBrowseEndpointChannel(node: unknown, depth = 0): { channelId: string; handle: string | null } | null {
  if (!node || typeof node !== 'object' || depth > 20) return null
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findBrowseEndpointChannel(item, depth + 1)
      if (found) return found
    }
    return null
  }
  const record = node as Record<string, any>
  const browse = record.browseEndpoint
  if (browse && typeof browse.browseId === 'string' && /^UC[\w-]{21,24}$/.test(browse.browseId)) {
    return {
      channelId: browse.browseId,
      handle: normalizeHandle(browse.canonicalBaseUrl),
    }
  }
  for (const key of Object.keys(record)) {
    const val = record[key]
    if (val && typeof val === 'object') {
      const found = findBrowseEndpointChannel(val, depth + 1)
      if (found) return found
    }
  }
  return null
}

export function extractWatchPageChannels(
  initialData: unknown,
  playerVideoDetails?: { channelId?: string; author?: string } | null,
  htmlText?: string
): {
  channelId: string | null
  channelTitle: string | null
  channelHandle: string | null
  channelAvatarUrl: string | null
  collaborators: FtVideoChannel[]
} {
  const collabMap = new Map<string, FtVideoChannel>()
  let primaryId: string | null =
    typeof playerVideoDetails?.channelId === 'string' && /^UC[\w-]{21,24}$/.test(playerVideoDetails.channelId)
      ? playerVideoDetails.channelId
      : null
  let primaryTitle: string | null =
    typeof playerVideoDetails?.author === 'string' && playerVideoDetails.author.trim()
      ? playerVideoDetails.author.trim()
      : null
  let primaryHandle: string | null = null
  let primaryAvatar: string | null = null

  const addChannel = (item: Partial<FtVideoChannel> & { channelId?: string | null; preferExactTitle?: boolean }) => {
    const cid = typeof item.channelId === 'string' ? item.channelId.trim() : ''
    if (!/^UC[\w-]{21,24}$/.test(cid)) return
    const existing = collabMap.get(cid)
    const nextTitle = (item.title || '').trim()
    const nextHandle = normalizeHandle(item.handle)
    const nextAvatar = normalizeAvatarUrl(item.avatarUrl)
    if (!existing) {
      collabMap.set(cid, {
        channelId: cid,
        title: nextTitle || cid,
        handle: nextHandle,
        avatarUrl: nextAvatar,
      })
    } else {
      if (nextTitle && (existing.title === cid || !existing.title || (item.preferExactTitle && nextTitle !== cid))) {
        existing.title = nextTitle
      }
      if (!existing.handle && nextHandle) existing.handle = nextHandle
      if (!existing.avatarUrl && nextAvatar) existing.avatarUrl = nextAvatar
    }
  }

  // Only extract collaborating listItemViewModel entries from inside the video
  // owner subtree (e.g. showDialogCommand). Walking the full ytInitialData tree
  // would pull unrelated channels from sidebar lockups, panels, or mentions.
  const walkOwnerDialog = (node: unknown, depth = 0): void => {
    if (!node || typeof node !== 'object' || depth > 25) return
    if (Array.isArray(node)) {
      for (const item of node) walkOwnerDialog(item, depth + 1)
      return
    }
    const record = node as Record<string, any>

    if (record.listItemViewModel && typeof record.listItemViewModel === 'object') {
      const livm = record.listItemViewModel
      // rendererContext may hold only accessibilityContext without browseEndpoint,
      // so fall back to leadingAccessory (which carries /@handle) and then livm itself.
      const browse =
        findBrowseEndpointChannel(livm.rendererContext) ||
        findBrowseEndpointChannel(livm.leadingAccessory) ||
        findBrowseEndpointChannel(livm)
      if (browse?.channelId) {
        const title = typeof livm.title?.content === 'string' ? livm.title.content.trim() : ''
        const subtitle = typeof livm.subtitle?.content === 'string' ? livm.subtitle.content : ''
        const handleFromSub = normalizeHandle(subtitle) || browse.handle
        const avatarSources =
          livm.leadingAccessory?.avatarViewModel?.image?.sources ||
          livm.leadingAccessory?.decoratedAvatarViewModel?.avatar?.avatarViewModel?.image?.sources
        const avatarUrl = Array.isArray(avatarSources) && avatarSources.length > 0
          ? avatarSources[avatarSources.length - 1]?.url
          : null
        addChannel({
          channelId: browse.channelId,
          title: title || browse.channelId,
          handle: handleFromSub,
          avatarUrl,
          preferExactTitle: Boolean(title),
        })
      }
    }

    for (const key of Object.keys(record)) {
      const val = record[key]
      if (val && typeof val === 'object') {
        walkOwnerDialog(val, depth + 1)
      }
    }
  }

  const walkOwner = (node: unknown, depth = 0): void => {
    if (!node || typeof node !== 'object' || depth > 28) return
    if (Array.isArray(node)) {
      for (const item of node) walkOwner(item, depth + 1)
      return
    }
    const record = node as Record<string, any>

    if (record.videoOwnerRenderer && typeof record.videoOwnerRenderer === 'object') {
      const vor = record.videoOwnerRenderer
      const browse = vor.navigationEndpoint?.browseEndpoint || findBrowseEndpointChannel(vor)
      const ownerId = browse?.browseId || browse?.channelId || null
      const ownerTitle =
        textFromTextContainer(vor.title) ||
        (typeof vor.attributedTitle?.content === 'string' ? vor.attributedTitle.content.trim() : null)
      const ownerHandle = normalizeHandle(browse?.canonicalBaseUrl) || (browse && 'handle' in browse ? browse.handle : null)
      const ownerAvatar = normalizeAvatarUrl(pickBestThumbnail(vor.thumbnail))
      if (ownerId && /^UC[\w-]{21,24}$/.test(ownerId)) {
        if (!primaryId) primaryId = ownerId
        if (!primaryTitle && ownerTitle && !/\band\s+\d+\s+more\b/i.test(ownerTitle)) primaryTitle = ownerTitle
        if (!primaryHandle && ownerHandle) primaryHandle = ownerHandle
        if (!primaryAvatar && ownerAvatar) primaryAvatar = ownerAvatar
        addChannel({
          channelId: ownerId,
          title: ownerTitle && !/\band\s+\d+\s+more\b/i.test(ownerTitle) ? ownerTitle : (primaryTitle || ownerId),
          handle: ownerHandle,
          avatarUrl: ownerAvatar,
        })
      }
      if (Array.isArray(vor.title?.runs)) {
        for (const run of vor.title.runs) {
          const runBrowse = run?.navigationEndpoint?.browseEndpoint
          const runCid = typeof runBrowse?.browseId === 'string' ? runBrowse.browseId : ''
          const runTitle = typeof run?.text === 'string' ? run.text.trim() : ''
          if (/^UC[\w-]{21,24}$/.test(runCid) && runTitle && !/\band\s+\d+\s+more\b/i.test(runTitle)) {
            addChannel({
              channelId: runCid,
              title: runTitle,
              handle: normalizeHandle(runBrowse?.canonicalBaseUrl),
            })
          }
        }
      }
      walkOwnerDialog(vor, 0)
    }

    for (const key of Object.keys(record)) {
      if (key === 'videoOwnerRenderer') continue
      const val = record[key]
      if (val && typeof val === 'object') {
        walkOwner(val, depth + 1)
      }
    }
  }

  if (initialData) {
    walkOwner(initialData)
  }

  if (!primaryId && htmlText) {
    const channelIdMatch = htmlText.match(/"channelId":"(UC[\w-]{21,24})"/) || htmlText.match(/"externalChannelId":"(UC[\w-]{21,24})"/)
    if (channelIdMatch) primaryId = channelIdMatch[1]
  }
  if (!primaryHandle && htmlText) {
    primaryHandle = pickHandle(htmlText)
  }
  if (!primaryAvatar && htmlText) {
    const ownerAvatarMatch = htmlText.match(/"videoOwnerRenderer":\{[\s\S]{0,1500}?"thumbnails":\[\{"url":"([^"]+)"/)
    if (ownerAvatarMatch) primaryAvatar = normalizeAvatarUrl(ownerAvatarMatch[1])
  }

  if (primaryId) {
    addChannel({
      channelId: primaryId,
      title: primaryTitle || primaryId,
      handle: primaryHandle,
      avatarUrl: primaryAvatar,
    })
  }

  const collaborators = Array.from(collabMap.values())
  if (primaryId) {
    collaborators.sort((a, b) => (a.channelId === primaryId ? -1 : b.channelId === primaryId ? 1 : 0))
  }
  const resolvedPrimary = (primaryId && collabMap.get(primaryId)) || collaborators[0] || null

  return {
    channelId: resolvedPrimary?.channelId || primaryId,
    channelTitle: resolvedPrimary?.title || primaryTitle,
    channelHandle: resolvedPrimary?.handle || primaryHandle,
    channelAvatarUrl: resolvedPrimary?.avatarUrl || primaryAvatar,
    collaborators,
  }
}
