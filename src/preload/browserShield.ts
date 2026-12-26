import { ipcRenderer, webFrame } from 'electron'

interface EffectiveShieldConfig {
  easylistCore: boolean
  youtubeAdblock: boolean
  popupGuard: boolean
  strictCosmetic: boolean
  shieldPaused: boolean
}

const DEFAULT_CFG: EffectiveShieldConfig = {
  easylistCore: true,
  youtubeAdblock: true,
  popupGuard: true,
  strictCosmetic: true,
  shieldPaused: false
}

function buildMainWorldShieldScript(cfg: EffectiveShieldConfig, hostname: string): string {
  const isYouTube = /(^|\.)youtube(?:-nocookie)?\.com$/i.test(hostname)
  const flagsJson = JSON.stringify({
    youtubeAdblock: Boolean(cfg.youtubeAdblock && isYouTube),
    popupGuard: Boolean(cfg.popupGuard),
    strictCosmetic: Boolean(cfg.strictCosmetic)
  })

  return `(() => {
    try {
      if (window.__mycinemaShieldBootstrapped) return;
      window.__mycinemaShieldBootstrapped = true;
      const flags = ${flagsJson};
      const reportHit = (mod) => {
        try {
          window.dispatchEvent(new CustomEvent('__mycinema_shield_hit', { detail: mod }));
        } catch {}
      };

      // 1. Strict Anti-Adblock Bait Neutralizer (runs before page scripts)
      if (flags.strictCosmetic) {
        try {
          const origGetComputedStyle = window.getComputedStyle;
          window.getComputedStyle = function(el, pseudo) {
            if (el && el.className && typeof el.className === 'string' && el.className.includes('adsbox')) {
              return { display: 'block', visibility: 'visible', opacity: '1', width: '300px', height: '250px' };
            }
            return origGetComputedStyle.call(window, el, pseudo);
          };
          const origW = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
          const origH = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
          if (origW && origW.get) {
            Object.defineProperty(HTMLDivElement.prototype, 'offsetWidth', {
              get() {
                if (this.className && typeof this.className === 'string' && this.className.includes('adsbox')) return 300;
                return origW.get.call(this);
              },
              configurable: true
            });
          }
          if (origH && origH.get) {
            Object.defineProperty(HTMLDivElement.prototype, 'offsetHeight', {
              get() {
                if (this.className && typeof this.className === 'string' && this.className.includes('adsbox')) return 250;
                return origH.get.call(this);
              },
              configurable: true
            });
          }
        } catch {}
      }

      // 1b. Block browser notification spam & sweep floating In-Page Push / corner popup ads
      if (flags.popupGuard || flags.strictCosmetic) {
        try {
          if (typeof Notification !== 'undefined') {
            Notification.requestPermission = () => Promise.resolve('denied');
          }
        } catch {}

        const PUSH_AD_SELECTORS = [
          '[id*="inpage-push"]', '[class*="inpage-push"]',
          '[id*="social-bar"]', '[class*="social-bar"]',
          '[id*="ipush"]', '[class*="ipush"]',
          '[data-zone]', '[data-ad-zone]',
          '[id*="push-notif"]', '[class*="push-notif"]',
          'iframe[src*="highperformanceformat"]', 'iframe[src*="effectivegatecpm"]',
          'iframe[src*="profitablecpmrate"]', 'iframe[src*="topcreativeformat"]',
          'iframe[src*="magsrv"]', 'iframe[src*="realsrv"]', 'iframe[src*="exdynsrv"]',
          'iframe[src*="tsyndicate"]', 'iframe[src*="acscdn"]'
        ].join(',');

        const AD_TEXT_RE = /operagx|opera\\s*gx|free\\s*download|download\\s*now|डाउनलोड\\s*करें|install\\s*now|update\\s*required|allow\\s*notifications|click\\s*allow|sponsored|in-?page\\s*push/i;
        const AD_HOST_RE = /bonuscaf|adsboosters|agl002|moraeirrupt|onclickalgo|onclickmega|deloplen|propeller|propush|notix|adsterra|monetag|highperformanceformat|profitablegatecpm|profitablecpmrate|effectivegatecpm|topcreativeformat|magsrv|realsrv|exdynsrv|tsyndicate|acscdn|zoneid=|clickid=/i;
        const MYCINEMA_IDS = new Set(['mycinema-back-btn', 'mycinema-popup-toolbar', 'mycinema-download-hud', 'mycinema-added-banner']);

        const isFloatingPushPopup = (el) => {
          if (!el || el.nodeType !== 1) return false;
          if (el.id && MYCINEMA_IDS.has(el.id)) return false;
          if (el.id === 'movie_player' || (el.querySelector && el.querySelector('video'))) return false;
          const style = window.getComputedStyle(el);
          if (style.position !== 'fixed') return false;
          const z = parseInt(style.zIndex, 10) || 0;
          if (z < 99999) return false;

          const rect = el.getBoundingClientRect();
          const winW = window.innerWidth || document.documentElement.clientWidth || 1280;
          const winH = window.innerHeight || document.documentElement.clientHeight || 720;
          // Corner / floating card dimensions (not full-screen modal, not thin navbar)
          if (rect.width < 120 || rect.width > 560 || rect.height < 50 || rect.height > 480) return false;
          const nearRight = winW - rect.right <= 80;
          const nearLeft = rect.left <= 80;
          const nearTop = rect.top <= 120;
          const nearBottom = winH - rect.bottom <= 120;
          if (!((nearRight || nearLeft) && (nearTop || nearBottom))) return false;

          // Strong signals of an in-page push ad widget
          if (z >= 2147483000) return true;
          if (el.shadowRoot) return true;
          if (el.tagName === 'IFRAME') return true;
          if (el.querySelector && el.querySelector('iframe')) return true;

          const attrBlob = (
            (el.id || '') + ' ' +
            (typeof el.className === 'string' ? el.className : '') + ' ' +
            (el.getAttribute && (el.getAttribute('data-zone') || el.getAttribute('data-ad') || '') || '')
          ).toLowerCase();
          if (/inpage|ipush|ipp|social-?bar|push-?ad|popunder|adsterra|monetag|propeller|smartlink/.test(attrBlob)) return true;

          const text = (el.textContent || '').trim();
          if (text && AD_TEXT_RE.test(text)) return true;

          if (el.querySelectorAll) {
            const links = el.querySelectorAll('a[href]');
            for (const a of links) {
              const href = a.getAttribute('href') || '';
              if (AD_HOST_RE.test(href)) return true;
            }
          }
          return false;
        };

        const sweepFloatingAds = () => {
          try {
            let removedAny = false;
            document.querySelectorAll(PUSH_AD_SELECTORS).forEach(el => {
              try {
                if (el.id && MYCINEMA_IDS.has(el.id)) return;
                el.remove();
                removedAny = true;
              } catch {}
            });

            const candidates = document.querySelectorAll('body > div, body > aside, body > section, body > iframe, body > a, [style*="position: fixed"], [style*="position:fixed"], [style*="z-index"]');
            for (const el of candidates) {
              if (isFloatingPushPopup(el)) {
                try {
                  el.remove();
                  removedAny = true;
                } catch {}
              }
            }
            if (removedAny) reportHit('popupGuard');
          } catch {}
        };

        const startPushWatcher = () => {
          sweepFloatingAds();
          setInterval(sweepFloatingAds, 1200);
          if (document.body) {
            const mo = new MutationObserver((mutations) => {
              let shouldSweep = false;
              for (const m of mutations) {
                if (m.addedNodes && m.addedNodes.length > 0) {
                  shouldSweep = true;
                  break;
                }
              }
              if (shouldSweep) sweepFloatingAds();
            });
            mo.observe(document.body, { childList: true, subtree: true });
          }
        };

        if (document.readyState === 'loading') {
          document.addEventListener('DOMContentLoaded', startPushWatcher, { once: true });
        } else {
          startPushWatcher();
        }
      }

      // 2. YouTube Video, Player JSON & Enforcement Blocker
      if (flags.youtubeAdblock) {
        const stripAdKeys = (obj) => {
          if (!obj || typeof obj !== 'object') return obj;
          let removed = false;
          if (Array.isArray(obj.adPlacements) && obj.adPlacements.length > 0) {
            obj.adPlacements = [];
            removed = true;
          }
          if (Array.isArray(obj.playerAds) && obj.playerAds.length > 0) {
            obj.playerAds = [];
            removed = true;
          }
          if (Array.isArray(obj.adSlots) && obj.adSlots.length > 0) {
            obj.adSlots = [];
            removed = true;
          }
          if (obj.adBreakHeartbeatParams) {
            delete obj.adBreakHeartbeatParams;
            removed = true;
          }
          if (obj.playerResponse && typeof obj.playerResponse === 'object') {
            if (stripAdKeys(obj.playerResponse)) removed = true;
          }
          if (removed) reportHit('youtubeAdblock');
          return obj;
        };

        // Trap initial inline ytInitialPlayerResponse assignment
        try {
          let storedInitialResp = window.ytInitialPlayerResponse;
          if (storedInitialResp) stripAdKeys(storedInitialResp);
          Object.defineProperty(window, 'ytInitialPlayerResponse', {
            configurable: true,
            get() { return storedInitialResp; },
            set(val) {
              storedInitialResp = stripAdKeys(val);
            }
          });
        } catch {}

        // Intercept JSON.parse for YouTube player payloads
        try {
          const origParse = JSON.parse;
          JSON.parse = function(text, reviver) {
            const parsed = origParse.call(this, text, reviver);
            if (parsed && typeof parsed === 'object' && ('adPlacements' in parsed || 'playerAds' in parsed || 'adSlots' in parsed || 'playerResponse' in parsed)) {
              stripAdKeys(parsed);
            }
            return parsed;
          };
        } catch {}

        // Intercept Response.prototype.json (used by YouTube Polymer fetch)
        try {
          const origRespJson = Response.prototype.json;
          Response.prototype.json = function() {
            return origRespJson.call(this).then((data) => {
              if (data && typeof data === 'object' && ('adPlacements' in data || 'playerAds' in data || 'adSlots' in data || 'playerResponse' in data)) {
                stripAdKeys(data);
              }
              return data;
            });
          };
        } catch {}

        // Fallback skip/fast-forward for any pre-roll or mid-roll ad that slips through
        let savedMute = null;
        const sweepYouTubeAds = () => {
          try {
            // Click skip buttons immediately
            const skipSelectors = [
              '.ytp-ad-skip-button',
              '.ytp-ad-skip-button-modern',
              '.ytp-skip-ad-button',
              '.ytp-ad-skip-button-slot button',
              'button[id^="skip-button"]'
            ];
            for (const sel of skipSelectors) {
              const btn = document.querySelector(sel);
              if (btn && typeof btn.click === 'function') {
                btn.click();
                reportHit('youtubeAdblock');
              }
            }

            // Dismiss YouTube anti-adblock enforcement popup
            const enforcement = document.querySelector('ytd-enforcement-message-view-model');
            if (enforcement) {
              const dialog = enforcement.closest('tp-yt-paper-dialog') || enforcement;
              dialog.remove();
              const mainVid = document.querySelector('video.html5-main-video');
              if (mainVid && mainVid.paused) {
                mainVid.play().catch(() => {});
              }
              reportHit('youtubeAdblock');
            }

            // Fast-forward active ad playback
            const player = document.getElementById('movie_player');
            const video = document.querySelector('#movie_player video.html5-main-video');
            if (player && video) {
              const isAd = player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting');
              if (isAd) {
                if (savedMute === null) savedMute = video.muted;
                video.muted = true;
                if (Number.isFinite(video.duration) && video.duration > 0 && video.currentTime < video.duration - 0.1) {
                  video.currentTime = video.duration;
                } else {
                  video.playbackRate = 16;
                }
                reportHit('youtubeAdblock');
              } else if (savedMute !== null) {
                video.muted = savedMute;
                savedMute = null;
                if (video.playbackRate > 2) video.playbackRate = 1;
              }
            }
          } catch {}
        };

        const startWatcher = () => {
          sweepYouTubeAds();
          setInterval(sweepYouTubeAds, 300);
          if (document.body) {
            const mo = new MutationObserver(() => sweepYouTubeAds());
            mo.observe(document.body, { childList: true, subtree: true });
          }
        };

        if (document.readyState === 'loading') {
          document.addEventListener('DOMContentLoaded', startWatcher, { once: true });
        } else {
          startWatcher();
        }
      }
    } catch {}
  })();`
}

try {
  if (typeof window !== 'undefined' && window === window.top) {
    let lastMouseNavAt = 0
    const blockSideButton = (e: MouseEvent) => {
      if (e.button === 3 || e.button === 4) {
        e.preventDefault()
        e.stopPropagation()
      }
    }
    const handleSideButton = (e: MouseEvent) => {
      if (e.button !== 3 && e.button !== 4) return
      e.preventDefault()
      e.stopPropagation()
      const now = Date.now()
      if (now - lastMouseNavAt < 180) return
      lastMouseNavAt = now
      ipcRenderer.send('browser-mouse-nav', e.button === 3 ? 'back' : 'forward')
    }
    window.addEventListener('mousedown', blockSideButton, true)
    window.addEventListener('mouseup', handleSideButton, true)
    window.addEventListener('auxclick', blockSideButton, true)
  }
} catch {}

try {
  if (typeof window !== 'undefined' && /^https?:/i.test(window.location.href)) {
    const cfg = (ipcRenderer.sendSync('browser-get-effective-shield-config', window.location.href) ||
      DEFAULT_CFG) as EffectiveShieldConfig

    if (!cfg.shieldPaused) {
      let host = ''
      try {
        host = new URL(window.location.href).hostname.toLowerCase()
      } catch {}

      let lastHitReportAt = 0
      window.addEventListener('__mycinema_shield_hit', ((e: CustomEvent<string>) => {
        const mod = e?.detail
        if (
          mod === 'easylistCore' ||
          mod === 'youtubeAdblock' ||
          mod === 'popupGuard' ||
          mod === 'strictCosmetic'
        ) {
          const now = Date.now()
          if (now - lastHitReportAt > 400) {
            lastHitReportAt = now
            ipcRenderer.send('browser-shield-hit', mod)
          }
        }
      }) as EventListener)

      const script = buildMainWorldShieldScript(cfg, host)
      void webFrame.executeJavaScript(script, true).catch(() => {})
    }
  }
} catch {
  // Never block page load if shield preload encounters an edge-case frame
}
