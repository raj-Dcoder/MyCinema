import { app, session, webContents } from 'electron'
import { promises as fsp } from 'fs'
import path from 'path'
import { ElectronBlocker, NetworkFilter } from '@ghostery/adblocker-electron'
import { DOWNLOAD_SITES } from './downloadSites'
import { isYoutubeAdUrl } from './browserTabUtils'
import {
  AdblockModuleKey,
  BrowserAdblockConfig,
  DEFAULT_ADBLOCK_CONFIG
} from '../shared/browserTypes'

// ─── Lightweight popup adblocker ─────────────────────────────────────────────
// Same idea as uBlock Origin (block known ad/tracker hosts + hide leftover ad
// elements), but without shipping a full extension engine: the in-app popup is
// only used for movie-site browsing, so a curated host list + cosmetic CSS
// covers the ad networks those pages actually use (Propeller, Adsterra,
// PopAds, Monetag, Hilltop, Taboola/Outbrain widgets, etc.).
//
// It deliberately runs on a DEDICATED popup partition (`persist:webpopup`) so
// the main window session (YouTube embeds, TMDB API, streaming) is untouched.
// Main-frame navigations are never blocked — only sub-resources (scripts,
// iframes, XHRs, images, beacons) and popup windows — so a site's own
// "continue / download" flow can never dead-end; the worst case is the user
// sees the page and taps the existing back button.

export const POPUP_PARTITION = 'persist:webpopup'

const BLOCKED_HOST_SUFFIXES = [
  // Google / big-tech ads + analytics
  'doubleclick.net',
  'googlesyndication.com',
  'googleadservices.com',
  'google-analytics.com',
  'googletagmanager.com',
  'googletagservices.com',
  '2mdn.net',
  // Programmatic / RTB
  'adnxs.com',
  'criteo.com',
  'criteo.net',
  'rubiconproject.com',
  'pubmatic.com',
  'openx.net',
  'openx.com',
  'amazon-adsystem.com',
  'lijit.com',
  'mathtag.com',
  'bluekai.com',
  'agkn.com',
  'demdex.net',
  'moatads.com',
  'gumgum.com',
  // Native / widget ads
  'taboola.com',
  'outbrain.com',
  'revcontent.com',
  'mgid.com',
  'adblade.com',
  'runative.com',
  // Popunder / push networks (the bulk of movie-site ads)
  'propellerads.com',
  'propellerclick.com',
  'propellerpops.com',
  'adsterra.com',
  'popads.net',
  'popcash.net',
  'popmyads.com',
  'monetag.com',
  'hilltopads.net',
  'hilltopads.com',
  'adcash.com',
  'exoclick.com',
  'juicyads.com',
  'clickadu.com',
  'yllix.com',
  'adtraffic.com',
  'adsupply.com',
  'bidvertiser.com',
  'adnami.io',
  'inseon.io',
  // Misc trackers / counters
  'histats.com',
  'statcounter.com',
  'counter.yadro.ru',
  'mc.yandex.ru',
  'addthis.com',
  'sharethis.com',
  // Popunder / ad-network hosts observed on download mirrors
  'adsboosters.xyz',
  'agl002.online',
  'bonuscaf.com',
  'onclickalgo.com',
  'onclickmega.com',
  'alwingulla.com',
  'deloplen.com',
  'bidgear.com',
  'propush.me',
  'notix.io',
  'moraeirrupt.com',
  'cvt-s2.online',
  // Extra popunder / redirect networks
  'adhese.com',
  'adorika.com',
  'admixer.net',
  'adnami.io',
  'adplus.co.id',
  'adskeeper.com',
  'adsterrahub.com',
  'bumlam.com',
  'dable.io',
  'engageya.com',
  'gorgeousground.com',
  'inpagepush.com',
  'jsecoin.com',
  'kixer.com',
  'loxodo.com',
  'media.net',
  'native-ads.com',
  'olesondev.com',
  'oonel.com',
  'oplata.cyou',
  'porngraph.com',
  'propeller-tracking.com',
  'realdatingaccess.com',
  'richpays.com',
  'smrtb.com',
  'tacoda.net',
  'trafficjunky.net',
  'traffichaus.com',
  'trafmag.com',
  'videoadex.com',
  'voluum.com',
  'zedo.com',
  'zemanta.com',
  // In-page push / social-bar / rotating ad networks (Adsterra, Monetag, Propeller, ExoClick)
  'highperformanceformat.com',
  'profitabledisplaynetwork.com',
  'profitablecpmrate.com',
  'profitablegatecpm.com',
  'topcreativeformat.com',
  'effectivegatecpm.com',
  'effectiveratecpm.com',
  'highcpmgate.com',
  'highrevenuegate.com',
  'pl2.profitablegatecpm.com',
  'magsrv.com',
  'realsrv.com',
  'exdynsrv.com',
  'pemsrv.com',
  'tzegilo.com',
  'pertawee.net',
  'dolohen.com',
  'nap5k.com',
  'groleegni.net',
  'vemtoutcheeg.com',
  'gizokraijaw.net',
  '3nbf4.com',
  'al5sm.com',
  'madurird.com',
  'otieu.com',
  'izcle.com',
  'coupha.com',
  'oackor.com',
  'bvtpk.com',
  'tsyndicate.com',
  'acscdn.com',
  'a-ads.com',
  'galaksion.com',
  'pushub.net',
  'pushwelcome.com',
  'pushwhy.com'
]

const BLOCKED_PATH_SNIPPETS = [
  '/popunder',
  '/pop-up',
  'popads',
  '/banner-ads/',
  '/inpage',
  '/in-page-push',
  '/ipush',
  '/socialbar',
  '/social-bar',
  '/afu.php',
  '/ntfc.php',
  '/vignette',
  '/push-sdk',
  'invoke.js'
]

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return ''
  }
}

function isBlockedHost(host: string): boolean {
  if (!host) return false
  const bare = host.replace(/^www\./, '')
  return BLOCKED_HOST_SUFFIXES.some(suffix => bare === suffix || bare.endsWith(`.${suffix}`))
}

function hasBlockedPath(url: string): boolean {
  const lower = url.toLowerCase()
  return BLOCKED_PATH_SNIPPETS.some(snippet => lower.includes(snippet))
}

// ─── Strict third-party script policy (download-site pages only) ────────────
// Ad loaders on these pages rotate random domains (see ly.* hosts) that no
// list can catch by name. So on mirror/portal pages, third-party <script>s are
// guilty-until-allowlisted: only big public CDNs pass; the site's own scripts
// always pass. File hosts and research pages (Moctale etc.) are unaffected —
// the rule only applies while the page itself is a download-site host.
const SCRIPT_ALLOWLIST = [
  'ajax.googleapis.com',
  'code.jquery.com',
  'cdnjs.cloudflare.com',
  'cdn.jsdelivr.net',
  'unpkg.com',
  'stackpath.bootstrapcdn.com',
  'maxcdn.bootstrapcdn.com',
  'use.fontawesome.com',
  'fonts.googleapis.com',
  'fonts.gstatic.com'
]

function isDownloadSiteHost(host: string): boolean {
  if (!host) return false
  const lower = host.toLowerCase().replace(/^www\./, '')
  for (const site of DOWNLOAD_SITES) {
    try {
      const portalHost = new URL(site.portalUrl).host.toLowerCase().replace(/^www\./, '')
      if (lower === portalHost || lower.endsWith(`.${portalHost}`)) return true
    } catch {
      /* ignore */
    }
    if (site.domainHints.some(hint => lower.includes(hint.toLowerCase()))) return true
  }
  return false
}

function sameSite(a: string, b: string): boolean {
  return a === b || a === `www.${b}` || b === `www.${a}`
}

/** True when a script load should die under the strict policy. */
export function isStrictScriptBlock(scriptUrl: string, referrer: string): boolean {
  if (!/^https?:/i.test(scriptUrl)) return false
  const urlHost = hostnameOf(scriptUrl)
  const pageHost = hostnameOf(referrer || '').replace(/^www\./, '')
  if (!pageHost || !isDownloadSiteHost(pageHost)) return false
  if (sameSite(urlHost, pageHost)) return false
  if (SCRIPT_ALLOWLIST.some(allowed => urlHost === allowed || urlHost.endsWith(`.${allowed}`))) {
    return false
  }
  return true
}

// Site-specific network rules the public lists miss (rotating ad-loader hosts
// observed on these mirrors). Applied to the engine when it loads.
const CUSTOM_NETWORK_FILTERS = [
  '||moraeirrupt.com^',
  '||agl002.online^',
  '||adsboosters.xyz^',
  '||bonuscaf.com^',
  '||onclickalgo.com^',
  '||deloplen.com^',
  '||highperformanceformat.com^',
  '||profitablegatecpm.com^',
  '||profitablecpmrate.com^',
  '||topcreativeformat.com^',
  '||effectivegatecpm.com^',
  '||effectiveratecpm.com^',
  '||magsrv.com^',
  '||realsrv.com^',
  '||exdynsrv.com^',
  '||pemsrv.com^',
  '||acscdn.com^',
  '||tsyndicate.com^',
  '||tzegilo.com^',
  '||nap5k.com^',
  '||otieu.com^',
  '||al5sm.com^'
]

function applyCustomEngineFilters(engine: ElectronBlocker): void {
  try {
    const parsed = CUSTOM_NETWORK_FILTERS.map(rule => NetworkFilter.parse(rule)).filter(
      (filter): filter is NetworkFilter => filter !== null
    )
    if (parsed.length > 0) {
      engine.update({ newNetworkFilters: parsed })
    }
  } catch (err) {
    console.error('[PopupAdblock] Custom filters failed (engine lists still active):', err)
  }
}

/** True when a URL is ad/tracker noise (used for popups + sub-resources). */
export function isBlockedAdUrl(url: string): boolean {
  if (!/^https?:/i.test(url)) return false
  const host = hostnameOf(url)
  if (isBlockedHost(host)) return true
  if (hasBlockedPath(url)) return true
  const lower = url.toLowerCase()
  if (
    (lower.includes('/go/') && (host.includes('bonus') || host.includes('track') || host.includes('click') || host.includes('aff'))) ||
    host.includes('adsboosters') ||
    host.includes('agl002') ||
    host.includes('moraeirrupt') ||
    host.includes('bonuscaf') ||
    host.includes('onclickalgo') ||
    host.includes('onclickmega') ||
    host.includes('deloplen') ||
    host.includes('bidgear') ||
    host.includes('propush') ||
    host.includes('notix') ||
    host.includes('highperformanceformat') ||
    host.includes('profitablegatecpm') ||
    host.includes('profitablecpmrate') ||
    host.includes('effectivegatecpm') ||
    host.includes('effectiveratecpm') ||
    host.includes('topcreativeformat') ||
    host.includes('magsrv') ||
    host.includes('realsrv') ||
    host.includes('exdynsrv') ||
    host.includes('tsyndicate') ||
    (lower.includes('zoneid=') && (lower.includes('clickid=') || lower.includes('subid=') || lower.includes('pub=')))
  ) {
    return true
  }
  return false
}

/** Leftover ad containers / widgets hidden after each page loads. */
export const POPUP_COSMETIC_CSS = `
  ins.adsbygoogle, .adsbygoogle,
  [id^="div-gpt-ad"], [id^="ad-"], [id*="-ad-"],
  .popup-ad, #popup-ad, #popunder, [id*="popunder"], .popunder-backdrop,
  .ad-banner, .ads-banner, .advertisement, .sticky-ad, .bottom-ad,
  #interstitial, .interstitial, .overlay-ad, .fullpage-ad,
  [id*="taboola"], .tbl-feed-container,
  [id*="outbrain"], .ob-widget,
  [class*="sponsored-post"],
  [id*="inpage-push"], [class*="inpage-push"],
  [id*="social-bar"], [class*="social-bar"],
  [id*="ipush"], [class*="ipush"],
  [id*="ipp-"], [class*="ipp-"],
  [data-zone], [data-ad-zone],
  #bb-overlay-x7m4q2, .bb-overlay-x7m4q2,
  #banner-container, .banner-container,
  [class*="code-block"], [class*="ai-viewport"],
  iframe[src*="agl002"], iframe[src*="ads"], iframe[src*="doubleclick"], iframe[src*="popads"],
  iframe[src*="highperformanceformat"], iframe[src*="effectivegatecpm"], iframe[src*="profitablecpmrate"],
  iframe[src*="topcreativeformat"], iframe[src*="magsrv"], iframe[src*="realsrv"], iframe[src*="exdynsrv"],
  iframe[src*="tsyndicate"], iframe[src*="acscdn"],
  a[href*="bonuscaf"], a[href*="adsboosters"],
  .warn-box, .warn-box-inner, .open-chrome { display: none !important; pointer-events: none !important; }
  .warn-box ~ .download-links-div, .download-links-div, .watch-links-div { display: block !important; visibility: visible !important; opacity: 1 !important; }
`

// ─── Full filter-list engine (EasyList + EasyPrivacy grade) ──────────────────
// The curated host list below is only the offline fallback. Whenever possible
// the real engine — tens of thousands of network + cosmetic rules, cached on
// disk and refreshed every few days — does the blocking instead.
const ENGINE_CACHE_FILE = 'adblocker-engine.bin'
const ENGINE_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000

let enginePromise: Promise<ElectronBlocker | null> | null = null

function getEngineCachePath(): string {
  return path.join(app.getPath('userData'), ENGINE_CACHE_FILE)
}

async function loadEngine(): Promise<ElectronBlocker | null> {
  const cachePath = getEngineCachePath()
  try {
    try {
      const [stat, buf] = await Promise.all([fsp.stat(cachePath), fsp.readFile(cachePath)])
      const engine = ElectronBlocker.deserialize(
        new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
      )
      console.log('[PopupAdblock] Engine loaded from disk cache')
      if (Date.now() - stat.mtimeMs > ENGINE_MAX_AGE_MS) {
        void refreshEngineCache(cachePath)
      }
      return engine
    } catch {
      /* no usable cache — fetch fresh below */
    }
    const fresh = await ElectronBlocker.fromPrebuiltAdsAndTracking(fetch)
    try {
      await fsp.mkdir(path.dirname(cachePath), { recursive: true })
      await fsp.writeFile(cachePath, Buffer.from(fresh.serialize()))
    } catch {
      /* cache write is best-effort */
    }
    console.log('[PopupAdblock] Engine fetched fresh (ads + tracking lists)')
    return fresh
  } catch (err) {
    console.error('[PopupAdblock] Engine unavailable, host-list fallback active:', err)
    return null
  }
}

async function refreshEngineCache(cachePath: string): Promise<void> {
  try {
    const fresh = await ElectronBlocker.fromPrebuiltAdsAndTracking(fetch)
    await fsp.writeFile(cachePath, Buffer.from(fresh.serialize()))
    console.log('[PopupAdblock] Engine cache refreshed for next launch')
  } catch {
    /* next launch retries */
  }
}

function getEngine(): Promise<ElectronBlocker | null> {
  if (!enginePromise) enginePromise = loadEngine()
  return enginePromise
}

/** YouTube-specific ad/banner/enforcement CSS hidden when YouTube AdBlocker is enabled. */
export const YOUTUBE_COSMETIC_CSS = `
  ytd-ad-slot-renderer,
  ytd-in-feed-ad-layout-renderer,
  ytd-banner-promo-renderer,
  ytd-statement-banner-renderer,
  ytd-promoted-sparkles-web-renderer,
  ytd-promoted-sparkles-text-search-renderer,
  ytd-display-ad-renderer,
  ytd-companion-slot-renderer,
  ytd-action-companion-ad-renderer,
  ytd-merch-shelf-renderer,
  ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-ads"],
  #masthead-ad,
  #player-ads,
  .ytp-ad-overlay-container,
  .ytp-ad-text-overlay,
  .ytp-ad-image-overlay,
  .ytp-ad-action-interstitial,
  .ytp-featured-product,
  ytd-enforcement-message-view-model { display: none !important; pointer-events: none !important; }
`

const wiredSessions = new WeakSet<Electron.Session>()
const shieldPausedHosts = new Set<string>()
let currentAdblockConfig: BrowserAdblockConfig = { ...DEFAULT_ADBLOCK_CONFIG }
let adblockObserver: ((webContentsId: number, blockedUrl: string, moduleKey: AdblockModuleKey) => void) | null = null
let mediaSniffObserver: ((webContentsId: number, url: string, mimeType?: string | null, referrer?: string | null) => void) | null = null

export function setAdblockConfig(next: Partial<BrowserAdblockConfig>): BrowserAdblockConfig {
  currentAdblockConfig = {
    easylistCore: next.easylistCore ?? currentAdblockConfig.easylistCore,
    youtubeAdblock: next.youtubeAdblock ?? currentAdblockConfig.youtubeAdblock,
    popupGuard: next.popupGuard ?? currentAdblockConfig.popupGuard,
    strictCosmetic: next.strictCosmetic ?? currentAdblockConfig.strictCosmetic
  }
  return { ...currentAdblockConfig }
}

export function getAdblockConfig(): BrowserAdblockConfig {
  return { ...currentAdblockConfig }
}

function normalizeBareHost(hostOrUrl: string): string {
  if (!hostOrUrl) return ''
  let host = hostOrUrl.trim().toLowerCase()
  if (/^https?:\/\//i.test(host)) {
    host = hostnameOf(host)
  }
  return host.replace(/^www\./, '')
}

export function setShieldPausedForHost(hostOrUrl: string, paused: boolean): boolean {
  const bare = normalizeBareHost(hostOrUrl)
  if (!bare) return false
  if (paused) shieldPausedHosts.add(bare)
  else shieldPausedHosts.delete(bare)
  return shieldPausedHosts.has(bare)
}

export function isShieldPausedForHost(hostOrUrl: string): boolean {
  const bare = normalizeBareHost(hostOrUrl)
  if (!bare) return false
  return shieldPausedHosts.has(bare)
}

export function setAdblockObserver(
  observer: ((webContentsId: number, blockedUrl: string, moduleKey: AdblockModuleKey) => void) | null
): void {
  adblockObserver = observer
}

export function setMediaSniffObserver(
  observer: ((webContentsId: number, url: string, mimeType?: string | null, referrer?: string | null) => void) | null
): void {
  mediaSniffObserver = observer
}

function resolvePageUrlForRequest(details: { referrer?: string; webContentsId?: number }): string {
  if (details.referrer) return details.referrer
  if (details.webContentsId) {
    try {
      const wc = webContents.fromId(details.webContentsId)
      if (wc && !wc.isDestroyed()) return wc.getURL()
    } catch {}
  }
  return ''
}

function isMediaSniffCandidate(url: string, resourceType?: string, contentType?: string): boolean {
  const lower = url.toLowerCase()
  if (lower.includes('googlevideo.com') || lower.includes('youtube.com/') || lower.includes('range=')) {
    return false
  }
  const mime = (contentType || '').toLowerCase()
  if (mime.includes('mpegurl') || mime.includes('dash+xml') || (mime.startsWith('video/') && !mime.includes('mp2t'))) {
    return true
  }
  if (resourceType === 'media' || /\.(m3u8|mpd|mp4|mkv|webm|mov|m4v)(\?|#|$)/i.test(lower)) {
    return true
  }
  return false
}

/** Attach request-level blocking to a popup session. Idempotent. */
export function registerPopupAdblock(target?: Electron.Session): void {
  const ses = target || session.fromPartition(POPUP_PARTITION)
  if (wiredSessions.has(ses)) return
  wiredSessions.add(ses)

  let activeEngine: ElectronBlocker | null = null

  // Electron allows only one listener per webRequest event per session, and
  // ElectronBlocker.enableBlockingInSession overrides both onBeforeRequest and
  // onHeadersReceived. Keep unified handlers that always run Layer 1 strict
  // rules + media sniffing first and delegate to the Ghostery engine once ready.
  const installUnifiedHandlers = () => {
    ses.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => {
      const pageRef = resolvePageUrlForRequest(details)
      const pageHost = hostnameOf(pageRef)
      const shieldPaused = Boolean(pageHost && isShieldPausedForHost(pageHost))
      const cfg = currentAdblockConfig

      if (!shieldPaused) {
        // 1. Dedicated YouTube AdBlocker network layer
        if (cfg.youtubeAdblock && details.resourceType !== 'mainFrame' && isYoutubeAdUrl(details.url)) {
          if (details.webContentsId) adblockObserver?.(details.webContentsId, details.url, 'youtubeAdblock')
          callback({ cancel: true })
          return
        }
        // 2. Pop-Up & Redirect Guard host/path filter
        if (cfg.popupGuard && details.resourceType !== 'mainFrame' && isBlockedAdUrl(details.url)) {
          if (details.webContentsId) adblockObserver?.(details.webContentsId, details.url, 'popupGuard')
          callback({ cancel: true })
          return
        }
        // 3. Strict 3rd-party script firewall on download-site pages
        if (cfg.strictCosmetic && details.resourceType === 'script' && isStrictScriptBlock(details.url, pageRef)) {
          if (details.webContentsId) adblockObserver?.(details.webContentsId, details.url, 'strictCosmetic')
          callback({ cancel: true })
          return
        }
      }

      if (details.webContentsId && mediaSniffObserver && isMediaSniffCandidate(details.url, details.resourceType)) {
        mediaSniffObserver(details.webContentsId, details.url, null, pageRef || null)
      }

      // 4. Ghostery EasyList + EasyPrivacy engine
      if (cfg.easylistCore && activeEngine && !shieldPaused) {
        activeEngine.onBeforeRequest(details, (resp) => {
          if (resp?.cancel && details.webContentsId) {
            adblockObserver?.(details.webContentsId, details.url, 'easylistCore')
          }
          callback(resp)
        })
        return
      }
      callback({})
    })

    ses.webRequest.onHeadersReceived({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => {
      try {
        if (details.webContentsId && mediaSniffObserver && details.responseHeaders) {
          const ctHeader = Object.entries(details.responseHeaders).find(([k]) => k.toLowerCase() === 'content-type')
          const contentType = Array.isArray(ctHeader?.[1]) ? ctHeader[1][0] : ctHeader?.[1]
          if (contentType && isMediaSniffCandidate(details.url, details.resourceType, String(contentType))) {
            const pageRef = resolvePageUrlForRequest(details)
            mediaSniffObserver(details.webContentsId, details.url, String(contentType), pageRef || null)
          }
        }
      } catch {}

      const pageRef = resolvePageUrlForRequest(details)
      const pageHost = hostnameOf(pageRef)
      const shieldPaused = Boolean(pageHost && isShieldPausedForHost(pageHost))

      if (currentAdblockConfig.easylistCore && activeEngine && !shieldPaused) {
        activeEngine.onHeadersReceived(details, callback)
        return
      }
      callback({ cancel: false })
    })
  }

  // Layer 1 (always on from first tick).
  installUnifiedHandlers()

  // Layer 2 (when available): full EasyList-grade engine + cosmetic filters.
  void getEngine()
    .then(engine => {
      if (engine) {
        applyCustomEngineFilters(engine)
        engine.enableBlockingInSession(ses)
        activeEngine = engine
        installUnifiedHandlers()
        console.log('[PopupAdblock] Full filter engine + strict Layer 1 active on popup session')
      }
    })
    .catch(() => {
      /* fallback layer already active */
    })
}

export function getPopupSession(): Electron.Session {
  return session.fromPartition(POPUP_PARTITION)
}
