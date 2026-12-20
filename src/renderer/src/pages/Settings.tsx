import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { FolderOpen, Trash2, Plus, HardDrive, AlertTriangle, Check, X as CloseIcon, Maximize2, Download, Upload, Image as ImageIcon, Wifi, Bell, Compass, Globe, LayoutGrid, ShieldCheck, RotateCcw, Sun, Moon, Sparkles, Palette, ChevronDown, ChevronUp, Play, Star, Film, Wind, Sliders, Waves, Search, PanelTop, Pencil, Settings as SettingsIcon } from 'lucide-react'
import { ADBLOCK_MODULES_META, AdblockModuleKey, BrowserAdblockConfig, BrowserHomeLayout, DEFAULT_ADBLOCK_CONFIG, DEFAULT_BROWSER_HOME_LAYOUT } from '../../../shared/browserTypes'
import FocusTubeIcon from '../components/focus/FocusTubeIcon'
import ProfilePictureModal from '../components/ProfilePictureModal'
import PageHeader from '../components/PageHeader'
import { normalizeProfileImage, resolveProfileImageUrl } from '../utils/profileImage'
import { useTheme, ACCENT_PALETTE, HALO_INTENSITY_PRESETS, FLUID_AMBIENT_STYLES, ButtonAccentMode } from '../theme/ThemeContext'
import { ONLINE_PROGRESS_STORAGE_KEY, setOnlineProgressEnabledLocal, NOTIFY_NEW_EPISODES_KEY, setNewEpisodeNotifyLocal } from '../utils/streamResume'
import { cleanIpcError } from '../utils/ipcError'

// Darker, high-contrast versions of accents for light theme visibility
const LIGHT_MODE_ACCENT_HEX: Record<string, string> = {
  crimson: '#b91c1c',
  azure: '#0284c7',
  amethyst: '#7c3aed',
  emerald: '#047857',
  solaris: '#b45309',
  tangerine: '#c2410c',
  fuchsia: '#be185d',
  glacier: '#0e7490',
  indigo: '#4338ca',
  voltage: '#4d7c0f',
  terracotta: '#9a3412',
  platinum: '#334155',
}

type SettingsTabId = 'all' | 'general' | 'appearance' | 'streaming' | 'library' | 'backup'

const SETTINGS_TABS: Array<{ id: SettingsTabId; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'general', label: 'General' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'streaming', label: 'Streaming & Features' },
  { id: 'library', label: 'Library & Downloads' },
  { id: 'backup', label: 'Backup & Reset' },
]

interface DownloadDirInfo {
  currentPath: string
  defaultPath: string
  isCustom: boolean
}

interface DownloadStorageInfo {
  path: string
  free: number
  total: number
  used: number
  percentUsed: number
  error?: string
}

const Settings: React.FC = () => {
  const {
    theme,
    setTheme,
    atmosphericStudioEnabled,
    setAtmosphericStudioEnabled,
    accent,
    setAccent,
    currentAccent,
    haloIntensity,
    setHaloIntensity,
    currentHaloPreset,
    haloDiffusion,
    setHaloDiffusion,
    haloChroma,
    setHaloChroma,
    buttonAccentMode,
    setButtonAccentMode,
    customButtonAccent,
    setCustomButtonAccent,
    activeButtonAccent,
    ftBrandLock,
    setFtBrandLock,
    haloBreathing,
    setHaloBreathing,
    fluidAmbient,
    setFluidAmbient,
    fluidAmbientStyle,
    setFluidAmbientStyle,
    resetToDefaults,
  } = useTheme()
  const [folders, setFolders] = useState<any[]>([])
  const [scanning, setScanning] = useState<string | null>(null)
  const [userName, setUserName] = useState(() => localStorage.getItem('mycinema_user_name') || 'User')
  const [profileImage, setProfileImage] = useState<string | null>(() => localStorage.getItem('mycinema_profile_image'))
  const [profileImageFailed, setProfileImageFailed] = useState(false)
  const [isProfileModalOpen, setIsProfileModalOpen] = useState(false)
  const [isEditingName, setIsEditingName] = useState(false)
  const [tempName, setTempName] = useState(userName)
  const [launchFullscreen, setLaunchFullscreen] = useState(true)
  const [persistentWindowControls, setPersistentWindowControls] = useState(() => {
    try {
      return localStorage.getItem('mycinema_persistent_window_controls') === 'true'
    } catch {
      return false
    }
  })
  const [activeSettingsTab, setActiveSettingsTab] = useState<SettingsTabId>('all')
  const [settingsSearchQuery, setSettingsSearchQuery] = useState('')
  const [rememberOnlineProgress, setRememberOnlineProgress] = useState(() => {
    try {
      return localStorage.getItem(ONLINE_PROGRESS_STORAGE_KEY) !== 'false'
    } catch {
      return true
    }
  })
  const [notifyNewEpisodes, setNotifyNewEpisodes] = useState(() => {
    try {
      return localStorage.getItem(NOTIFY_NEW_EPISODES_KEY) !== 'false'
    } catch {
      return true
    }
  })
  // Focus Tube. Defaults to on; the main process owns the persisted value in
  // app-settings.json and mirrors it here so the toggle can never disagree.
  const [focusTubeEnabled, setFocusTubeEnabled] = useState(true)
  const [browserTabEnabled, setBrowserTabEnabled] = useState(true)
  const [openLinksInBrowserTab, setOpenLinksInBrowserTab] = useState(true)
  const [adblockConfig, setAdblockConfig] = useState<BrowserAdblockConfig>(DEFAULT_ADBLOCK_CONFIG)
  const [browserHomeLayout, setBrowserHomeLayout] = useState<BrowserHomeLayout>(DEFAULT_BROWSER_HOME_LAYOUT)
  const [moviePlayerEngine, setMoviePlayerEngine] = useState<'mpv' | 'chromium'>('mpv')
  const [mpvAvailable, setMpvAvailable] = useState<boolean | null>(null)
  const [folderMessage, setFolderMessage] = useState<{ text: string; isError?: boolean } | null>(null)
  const [profileMessage, setProfileMessage] = useState<string | null>(null)
  const [clearingData, setClearingData] = useState(false)
  const [backupBusy, setBackupBusy] = useState(false)
  const [backupMessage, setBackupMessage] = useState<string | null>(null)
  const contrastAccentHex = theme === 'light' ? (LIGHT_MODE_ACCENT_HEX[accent] || '#b91c1c') : currentAccent.hex

  // Download Directory state
  const [downloadDirInfo, setDownloadDirInfo] = useState<DownloadDirInfo | null>(null)
  const [downloadDirStorage, setDownloadDirStorage] = useState<DownloadStorageInfo | null>(null)
  const [downloadDirBusy, setDownloadDirBusy] = useState(false)
  const [downloadDirMessage, setDownloadDirMessage] = useState<{ text: string; isError?: boolean } | null>(null)

  const formatStorageBytes = (bytes?: number) => {
    if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '0 B'
    const units = ['B', 'KB', 'MB', 'GB', 'TB']
    const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
    return `${(bytes / Math.pow(1024, i)).toFixed(1)} ${units[i]}`
  }

  const fetchDownloadDir = async () => {
    try {
      const api = (window as any)?.api
      if (typeof api?.getDownloadDir === 'function') {
        const info = await api.getDownloadDir()
        setDownloadDirInfo(info)
      }
      if (typeof api?.getDownloadsStorage === 'function') {
        const storage = await api.getDownloadsStorage()
        setDownloadDirStorage(storage)
      }
    } catch (err) {
      console.error('Failed to load download directory info:', err)
    }
  }

  const handleChangeDownloadDir = async () => {
    if (downloadDirBusy) return
    setDownloadDirMessage(null)
    try {
      const selected = await window.api.selectFolder()
      if (!selected) return // canceled by user
      setDownloadDirBusy(true)
      const res = await (window as any).api.setDownloadDir(selected)
      setDownloadDirInfo(res)
      setDownloadDirMessage({ text: 'Download location updated successfully!' })
      const storage = await window.api.getDownloadsStorage().catch(() => null)
      if (storage) setDownloadDirStorage(storage)
    } catch (err: any) {
      setDownloadDirMessage({ text: cleanIpcError(err, 'Failed to update download folder'), isError: true })
    } finally {
      setDownloadDirBusy(false)
    }
  }

  const handleResetDownloadDir = async () => {
    if (downloadDirBusy) return
    setDownloadDirMessage(null)
    setDownloadDirBusy(true)
    try {
      const res = await (window as any).api.resetDownloadDir()
      setDownloadDirInfo(res)
      setDownloadDirMessage({ text: 'Reset to default download location.' })
      const storage = await window.api.getDownloadsStorage().catch(() => null)
      if (storage) setDownloadDirStorage(storage)
    } catch (err: any) {
      setDownloadDirMessage({ text: cleanIpcError(err, 'Failed to reset download folder'), isError: true })
    } finally {
      setDownloadDirBusy(false)
    }
  }

  const handleOpenDownloadDir = async () => {
    try {
      await window.api.openDownloadsFolder()
    } catch (err: any) {
      setDownloadDirMessage({ text: cleanIpcError(err, 'Could not open folder in Explorer'), isError: true })
    }
  }
  // Web download sites — manual domain override when auto-resolve fails.
  interface DownloadSiteStatus {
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
  const [downloadSites, setDownloadSites] = useState<DownloadSiteStatus[]>([])
  const [downloadSiteDrafts, setDownloadSiteDrafts] = useState<Record<string, string>>({})
  const [downloadSiteBusyId, setDownloadSiteBusyId] = useState<string | null>(null)
  const [downloadSiteMessage, setDownloadSiteMessage] = useState<{ text: string; isError?: boolean } | null>(null)

  const fetchDownloadSites = async () => {
    try {
      const api = (window as any)?.api
      if (typeof api?.getDownloadSites !== 'function') return // stale preload
      const sites: DownloadSiteStatus[] = (await api.getDownloadSites()) || []
      setDownloadSites(sites)
      setDownloadSiteDrafts(prev => {
        const next = { ...prev }
        for (const site of sites) {
          if (next[site.id] === undefined && site.manual && site.domain) {
            next[site.id] = site.domain
          }
        }
        return next
      })
    } catch (err) {
      console.error('Failed to load download sites:', err)
    }
  }

  const handleSaveDownloadSiteDomain = async (siteId: string) => {
    const draft = (downloadSiteDrafts[siteId] || '').trim()
    if (!draft || downloadSiteBusyId) return
    setDownloadSiteBusyId(siteId)
    setDownloadSiteMessage(null)
    try {
      await (window as any).api.setDownloadSiteDomain(siteId, draft)
      setDownloadSiteMessage({ text: 'Saved. Detail screen will use your custom link.' })
      await fetchDownloadSites()
    } catch (err: any) {
      setDownloadSiteMessage({ text: cleanIpcError(err, 'Could not save that link.'), isError: true })
    } finally {
      setDownloadSiteBusyId(null)
    }
  }

  const handleRefreshDownloadSiteDomain = async (siteId: string) => {
    if (downloadSiteBusyId) return
    setDownloadSiteBusyId(siteId)
    setDownloadSiteMessage(null)
    try {
      const result = await (window as any).api.refreshDownloadSiteDomain(siteId)
      setDownloadSiteMessage({
        text: result?.stale
          ? `Could not verify a live mirror — ${result.domain} will open (cached/unverified).`
          : `Verified live link: ${result.domain}`,
        isError: Boolean(result?.stale)
      })
      await fetchDownloadSites()
    } catch (err: any) {
      setDownloadSiteMessage({ text: cleanIpcError(err, 'Refresh failed. Try again later.'), isError: true })
    } finally {
      setDownloadSiteBusyId(null)
    }
  }

  const handleResetDownloadSiteDomain = async (siteId: string) => {
    if (downloadSiteBusyId) return
    setDownloadSiteBusyId(siteId)
    setDownloadSiteMessage(null)
    try {
      await (window as any).api.resetDownloadSiteDomain(siteId)
      setDownloadSiteDrafts(prev => ({ ...prev, [siteId]: '' }))
      setDownloadSiteMessage({ text: 'Reset. App will auto-find the latest link again.' })
      await fetchDownloadSites()
    } catch (err: any) {
      console.error('Failed to reset download site:', err)
      setDownloadSiteMessage({ text: cleanIpcError(err, 'Failed to reset download site domain.'), isError: true })
    } finally {
      setDownloadSiteBusyId(null)
    }
  }

  const fetchFolders = async () => {
    const f = await window.api.getFolders()
    setFolders(f)
  }

  const handleSaveName = async () => {
    const prevName = userName
    const trimmed = tempName.trim() || 'User'
    setProfileMessage(null)
    setUserName(trimmed)
    localStorage.setItem('mycinema_user_name', trimmed)
    setIsEditingName(false)
    window.dispatchEvent(new Event('mycinema_name_updated'))
    try {
      await window.api.setUserProfile({ userName: trimmed })
    } catch (err: any) {
      console.error('Failed to persist user name:', err)
      setUserName(prevName)
      setTempName(prevName)
      localStorage.setItem('mycinema_user_name', prevName)
      window.dispatchEvent(new Event('mycinema_name_updated'))
      setProfileMessage(cleanIpcError(err, 'Failed to save profile name.'))
    }
  }

  const handleProfileImageChange = async (newImage: string | null) => {
    const prevImage = profileImage
    const normalizedImage = normalizeProfileImage(newImage) ?? null
    setProfileMessage(null)
    setProfileImage(normalizedImage)
    if (normalizedImage) {
      localStorage.setItem('mycinema_profile_image', normalizedImage)
    } else {
      localStorage.removeItem('mycinema_profile_image')
    }
    window.dispatchEvent(new Event('mycinema_profile_updated'))
    try {
      const res = await window.api.setUserProfile({ profileImage: normalizedImage })
      if (res?.profileImage) {
        const savedImage = normalizeProfileImage(res.profileImage) ?? null
        setProfileImage(savedImage)
        if (savedImage) {
          localStorage.setItem('mycinema_profile_image', savedImage)
        } else {
          localStorage.removeItem('mycinema_profile_image')
        }
      }
    } catch (err: any) {
      console.error('Failed to persist profile image:', err)
      setProfileImage(prevImage)
      if (prevImage) localStorage.setItem('mycinema_profile_image', prevImage)
      else localStorage.removeItem('mycinema_profile_image')
      window.dispatchEvent(new Event('mycinema_profile_updated'))
      setProfileMessage(cleanIpcError(err, 'Failed to save profile picture.'))
    }
  }

  useEffect(() => {
    const handleProfileUpdate = () => {
      setProfileImage(normalizeProfileImage(localStorage.getItem('mycinema_profile_image')) ?? null)
    }
    window.addEventListener('mycinema_profile_updated', handleProfileUpdate)
    return () => window.removeEventListener('mycinema_profile_updated', handleProfileUpdate)
  }, [])

  useEffect(() => {
    setProfileImageFailed(false)
  }, [profileImage])

  useEffect(() => {
    fetchFolders()
    fetchDownloadSites()
    fetchDownloadDir()
    const api = (window as any)?.api
    const unsubDir = api?.onDownloadDirChanged?.((info: DownloadDirInfo) => {
      setDownloadDirInfo(info)
      void api?.getDownloadsStorage?.().then(setDownloadDirStorage).catch(() => {})
    })
    const unsubSettings = api?.onAppSettingsChanged?.((settings: any) => {
      if (typeof settings?.launchFullscreen === 'boolean') {
        setLaunchFullscreen(settings.launchFullscreen)
      }
      if (typeof settings?.rememberOnlineProgress === 'boolean') {
        setRememberOnlineProgress(settings.rememberOnlineProgress)
        setOnlineProgressEnabledLocal(settings.rememberOnlineProgress)
      }
      if (typeof settings?.notifyNewEpisodes === 'boolean') {
        setNotifyNewEpisodes(settings.notifyNewEpisodes)
        setNewEpisodeNotifyLocal(settings.notifyNewEpisodes)
      }
      if (typeof settings?.focusTubeEnabled === 'boolean') {
        setFocusTubeEnabled(settings.focusTubeEnabled)
      }
      if (typeof settings?.browserTabEnabled === 'boolean') {
        setBrowserTabEnabled(settings.browserTabEnabled)
      }
      if (typeof settings?.openLinksInBrowserTab === 'boolean') {
        setOpenLinksInBrowserTab(settings.openLinksInBrowserTab)
      }
      if (settings?.moviePlayerEngine === 'chromium' || settings?.moviePlayerEngine === 'mpv') {
        setMoviePlayerEngine(settings.moviePlayerEngine)
      }
      if (typeof settings?.userName === 'string') {
        setUserName(settings.userName)
        setTempName(settings.userName)
        localStorage.setItem('mycinema_user_name', settings.userName)
      }
      if (settings?.profileImage !== undefined) {
        const normalizedImage = normalizeProfileImage(settings.profileImage) ?? null
        setProfileImage(normalizedImage)
        if (normalizedImage) localStorage.setItem('mycinema_profile_image', normalizedImage)
        else localStorage.removeItem('mycinema_profile_image')
      }
    })

    window.api.getAppSettings().then(settings => {
      setLaunchFullscreen(settings.launchFullscreen)
      if (typeof settings.rememberOnlineProgress === 'boolean') {
        setRememberOnlineProgress(settings.rememberOnlineProgress)
        setOnlineProgressEnabledLocal(settings.rememberOnlineProgress)
      }
      if (typeof settings.notifyNewEpisodes === 'boolean') {
        setNotifyNewEpisodes(settings.notifyNewEpisodes)
        setNewEpisodeNotifyLocal(settings.notifyNewEpisodes)
      }
      if (typeof settings.focusTubeEnabled === 'boolean') {
        setFocusTubeEnabled(settings.focusTubeEnabled)
      }
      if (typeof settings.browserTabEnabled === 'boolean') {
        setBrowserTabEnabled(settings.browserTabEnabled)
      }
      if (typeof settings.openLinksInBrowserTab === 'boolean') {
        setOpenLinksInBrowserTab(settings.openLinksInBrowserTab)
      }
      if (settings.moviePlayerEngine === 'chromium' || settings.moviePlayerEngine === 'mpv') {
        setMoviePlayerEngine(settings.moviePlayerEngine)
      }
      window.api.isMpvAvailable?.().then(avail => setMpvAvailable(Boolean(avail))).catch(() => setMpvAvailable(false))
      if (settings.userName) {
        setUserName(settings.userName)
        setTempName(settings.userName)
        localStorage.setItem('mycinema_user_name', settings.userName)
      }
      if (settings.profileImage !== undefined) {
        const normalizedImage = normalizeProfileImage(settings.profileImage) ?? null
        setProfileImage(normalizedImage)
        if (normalizedImage) localStorage.setItem('mycinema_profile_image', normalizedImage)
        else localStorage.removeItem('mycinema_profile_image')
      }
    }).catch(() => {})

    window.api.browserGetState?.().then(state => {
      if (state?.adblockConfig) setAdblockConfig(state.adblockConfig)
      if (state?.homeLayout) setBrowserHomeLayout(state.homeLayout)
    }).catch(() => {})

    const unsubBrowserState = window.api.onBrowserStateUpdated?.(state => {
      if (state?.adblockConfig) setAdblockConfig(state.adblockConfig)
      if (state?.homeLayout) setBrowserHomeLayout(state.homeLayout)
    })

    return () => {
      unsubDir?.()
      unsubSettings?.()
      unsubBrowserState?.()
    }
  }, [])

  const handleLaunchFullscreenChange = async (enabled: boolean) => {
    setLaunchFullscreen(enabled)
    try {
      const settings = await window.api.setLaunchFullscreen(enabled)
      setLaunchFullscreen(settings.launchFullscreen)
    } catch (err) {
      console.error('Failed to update fullscreen launch setting:', err)
      setLaunchFullscreen(!enabled)
    }
  }

  const handleNotifyNewEpisodesChange = async (enabled: boolean) => {
    setNotifyNewEpisodes(enabled)
    setNewEpisodeNotifyLocal(enabled)
    try {
      const setter = (window as any)?.api?.setNotifyNewEpisodes
      if (typeof setter !== 'function') return // stale preload: keep local-only value
      const settings = await setter.call((window as any).api, enabled)
      setNotifyNewEpisodes(settings.notifyNewEpisodes)
      setNewEpisodeNotifyLocal(settings.notifyNewEpisodes)
    } catch (err) {
      console.error('Failed to update new-episode alert setting:', err)
      setNotifyNewEpisodes(!enabled)
      setNewEpisodeNotifyLocal(!enabled)
    }
  }

  const handleRememberOnlineProgressChange = async (enabled: boolean) => {
    setRememberOnlineProgress(enabled)
    setOnlineProgressEnabledLocal(enabled)
    try {
      const setter = (window as any)?.api?.setRememberOnlineProgress
      if (typeof setter !== 'function') return // stale preload: keep local-only value
      const settings = await setter.call((window as any).api, enabled)
      setRememberOnlineProgress(settings.rememberOnlineProgress)
      setOnlineProgressEnabledLocal(settings.rememberOnlineProgress)
    } catch (err) {
      console.error('Failed to update online resume setting:', err)
      setRememberOnlineProgress(!enabled)
      setOnlineProgressEnabledLocal(!enabled)
    }
  }

  const handleFocusTubeChange = async (enabled: boolean) => {
    setFocusTubeEnabled(enabled)
    try {
      const setter = (window as any)?.api?.setFocusTubeEnabled
      if (typeof setter !== 'function') return // stale preload: keep local-only value
      const settings = await setter.call((window as any).api, enabled)
      setFocusTubeEnabled(settings.focusTubeEnabled)
    } catch (err) {
      console.error('Failed to update Focus Tube setting:', err)
      setFocusTubeEnabled(!enabled)
    }
  }

  const handleBrowserTabChange = async (enabled: boolean) => {
    setBrowserTabEnabled(enabled)
    try {
      const settings = await window.api.setBrowserTabEnabled?.(enabled)
      if (settings && typeof settings.browserTabEnabled === 'boolean') {
        setBrowserTabEnabled(settings.browserTabEnabled)
      }
    } catch (err) {
      console.error('Failed to update Browser Tab setting:', err)
      setBrowserTabEnabled(!enabled)
    }
  }

  const handleOpenLinksInBrowserTabChange = async (enabled: boolean) => {
    setOpenLinksInBrowserTab(enabled)
    try {
      const settings = await window.api.setOpenLinksInBrowserTab?.(enabled)
      if (settings && typeof settings.openLinksInBrowserTab === 'boolean') {
        setOpenLinksInBrowserTab(settings.openLinksInBrowserTab)
      }
    } catch (err) {
      console.error('Failed to update Browser link routing setting:', err)
      setOpenLinksInBrowserTab(!enabled)
    }
  }

  const handleToggleSettingsAdblock = async (key: AdblockModuleKey) => {
    const nextVal = !adblockConfig[key]
    setAdblockConfig(prev => ({ ...prev, [key]: nextVal }))
    try {
      const updated = await window.api.browserSetAdblockConfig?.({
        config: { [key]: nextVal },
        reloadActive: true
      })
      if (updated) setAdblockConfig(updated)
    } catch {
      setAdblockConfig(prev => ({ ...prev, [key]: !nextVal }))
    }
  }

  const handleBrowserHomeLayoutChange = async (layout: BrowserHomeLayout) => {
    setBrowserHomeLayout(layout)
    try {
      const updated = await window.api.browserSetHomeLayout?.(layout)
      if (updated) setBrowserHomeLayout(updated)
    } catch {}
  }

  const handleAddFolder = async () => {
    setFolderMessage(null)
    try {
      const path = await window.api.selectFolder()
      if (!path) return
      setScanning(path)
      const res: any = await window.api.scanFolder(path)
      if (res && res.ok === false) {
        setFolderMessage({ text: res.error || 'Could not scan the selected folder.', isError: true })
        return
      }
      await fetchFolders()
      setFolderMessage({ text: `Scanned and added "${path}".` })
    } catch (err: any) {
      setFolderMessage({ text: cleanIpcError(err, 'Failed to scan folder.'), isError: true })
    } finally {
      setScanning(null)
    }
  }

  const handleRemoveFolder = async (folderPath: string) => {
    const confirmed = window.confirm(`Remove "${folderPath}" and all its videos from the library?`)
    if (!confirmed) return
    setFolderMessage(null)
    try {
      await window.api.removeFolder(folderPath)
      await fetchFolders()
    } catch (err: any) {
      setFolderMessage({ text: cleanIpcError(err, 'Failed to remove folder.'), isError: true })
    }
  }

  const handleExportBackup = async () => {
    setBackupBusy(true)
    setBackupMessage(null)
    try {
      const result = await window.api.exportUserBackup()
      if (result.canceled) return
      if (!result.exported) {
        setBackupMessage(result.error || 'Backup export failed.')
        return
      }

      const ftText = (result.focusTubeCategories || result.focusTubeChannels)
        ? `, ${result.focusTubeCategories || 0} Focus Tube categories, ${result.focusTubeChannels || 0} channels`
        : ''

      setBackupMessage(`Exported ${result.folders || 0} folders, ${(result.externalWatchlist || 0) + (result.localWatchlist || 0)} watchlist items, ${result.favorites || 0} favorites, ${result.streamProgress || 0} online resumes, ${result.followedSeries || 0} followed series${ftText}.`)
    } catch (err: any) {
      setBackupMessage(cleanIpcError(err, 'Backup export failed.'))
    } finally {
      setBackupBusy(false)
    }
  }

  const handleImportBackup = async () => {
    setBackupBusy(true)
    setBackupMessage(null)
    try {
      const result = await window.api.importUserBackup()
      if (result.canceled) return
      if (!result.imported) {
        setBackupMessage(result.error || 'Backup import failed.')
        return
      }

      await fetchFolders()
      const watchlistCount = (result.externalWatchlistImported || 0) + (result.localWatchlistRestored || 0)
      const missingText = result.foldersMissing ? ` ${result.foldersMissing} folder${result.foldersMissing === 1 ? '' : 's'} not found.` : ''
      const ftText = (result.focusTubeCategoriesRestored || result.focusTubeChannelsRestored)
        ? `, restored ${result.focusTubeCategoriesRestored || 0} Focus Tube categories, ${result.focusTubeChannelsRestored || 0} channels`
        : ''

      setBackupMessage(`Imported ${result.foldersAdded || 0} folders, scanned ${result.foldersScanned || 0}, restored ${watchlistCount} watchlist items, ${result.favoritesRestored || 0} favorites, ${result.streamProgressRestored || 0} online resumes, ${result.followedSeriesRestored || 0} followed series${ftText}.${missingText}`)
    } catch (err: any) {
      setBackupMessage(cleanIpcError(err, 'Backup import failed.'))
    } finally {
      setBackupBusy(false)
    }
  }

  const handleClearAllData = async () => {
    if (clearingData) return
    setClearingData(true)
    try {
      await window.api.clearAllData()
    } catch (err) {
      console.error('Failed to clear all data:', err)
    } finally {
      setClearingData(false)
    }
  }

  const sectionTitleClass = theme === 'light'
    ? "settings-section-title text-[10px] font-black text-slate-800 uppercase tracking-[0.2em] ml-1 mb-3 block"
    : "settings-section-title text-[10px] font-black text-white/80 uppercase tracking-[0.2em] ml-1 mb-3 block"
  const panelClass = "settings-panel bg-[#0d121b] border border-white/10 rounded-3xl shadow-xl transition-all duration-300 hover:border-white/20 hover:shadow-2xl"
  const iconBoxClass = "settings-icon-box flex h-12 w-12 flex-shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-white/10 to-white/5 text-white/70 shadow-[inset_0_1px_1px_rgba(255,255,255,0.1)] ring-1 ring-white/5"
  const compactButtonClass = "inline-flex items-center justify-center gap-2 rounded-xl px-5 py-2.5 text-[11px] font-black uppercase tracking-widest transition-all duration-300 active:scale-95 disabled:cursor-not-allowed disabled:opacity-50 hover:-translate-y-0.5"

  const normalizedSettingsQuery = settingsSearchQuery.trim().toLowerCase()
  const searchTerms = useMemo(
    () => normalizedSettingsQuery.split(/\s+/).filter(Boolean),
    [normalizedSettingsQuery]
  )
  const matchesSearch = useCallback(
    (searchableText: string): boolean => {
      if (searchTerms.length === 0) return true
      const hay = searchableText.toLowerCase()
      return searchTerms.every(term => hay.includes(term))
    },
    [searchTerms]
  )

  // Individual setting matchers (every visible title, description, option & keyword)
  const showFullscreenSetting = matchesSearch(
    'application open in fullscreen launch mycinema immersive f11 style fullscreen mode lightweight controls'
  )
  const showAlwaysControlsSetting = matchesSearch(
    'application always show fullscreen controls keep slim top-right minimize exit close pinned corner hover'
  )
  const showMpvSetting = matchesSearch(
    'application dedicated gpu movie engine mpv active browser fallback unavailable hardware hevc 10-bit x265 dts eac3 audio d3d11va acceleration isolated buffer-free'
  )
  const showApplicationSection = showFullscreenSetting || showAlwaysControlsSetting || showMpvSetting

  const showThemeSetting = matchesSearch(
    'appearance theme deep cinematic dark warm paper light mode classic mycinema look'
  )

  const accentNamesText = useMemo(() => ACCENT_PALETTE.map(a => a.name).join(' '), [])
  const haloPresetsText = useMemo(() => HALO_INTENSITY_PRESETS.map(p => `${p.label} ${p.sublabel}`).join(' '), [])
  const fluidStylesText = useMemo(() => FLUID_AMBIENT_STYLES.map(s => `${s.name} ${s.subtitle}`).join(' '), [])

  const showStudioMaster = matchesSearch(
    'atmospheric cinematic studio master control customizable luminescence halo ambient backlights interactive ui color palettes active turned off classic mode orbs reset defaults shader'
  )
  const showAmbientPalette = matchesSearch(
    `atmospheric cinematic studio 1. ambient lighting luminescence halo glow signature illumination tint color palette 12 curated cinematic palettes ${accentNamesText}`
  )
  const showHaloIntensity = matchesSearch(
    `atmospheric cinematic studio ambient lighting luminescence halo intensity 4 presets ${haloPresetsText}`
  )
  const showHaloDiffusion = matchesSearch(
    'atmospheric cinematic studio ambient lighting luminescence diffusion radius spread focused theater bleed slider'
  )
  const showHaloChroma = matchesSearch(
    'atmospheric cinematic studio ambient lighting luminescence chroma vibrancy richness pastel cinema hyper slider'
  )
  const showFluidAmbient = matchesSearch(
    `atmospheric cinematic studio ambient lighting dynamic fluid light native webgl zero-lag real-time silk mesh wave lighting shader 30 fps virtual buffer auto-sleeps video playback style instant live preview ${fluidStylesText}`
  )
  const showHaloBreathing = matchesSearch(
    'atmospheric cinematic studio ambient lighting organic breathing pulse slow 12-second gentle living background halo orbs'
  )
  const showAmbientCategory1 =
    showAmbientPalette || showHaloIntensity || showHaloDiffusion || showHaloChroma || showFluidAmbient || showHaloBreathing

  const showButtonPalette = matchesSearch(
    `atmospheric cinematic studio 2. ui controls interactive accents buttons palette signature crimson red custom adaptive ambient independent color ${accentNamesText}`
  )
  const showFtBrandLock = matchesSearch(
    'atmospheric cinematic studio 2. ui controls interactive accents focus tube brand lock youtube red ambient accent feeds subscription pills player overlays'
  )
  const showAmbientCategory2 = showButtonPalette || showFtBrandLock
  const showStudioSection = showStudioMaster || showAmbientCategory1 || showAmbientCategory2

  const showRememberProgress = matchesSearch(
    'streaming remember online progress resume streamed movies episodes left off home device offline'
  )
  const showEpisodeAlerts = matchesSearch(
    'streaming new episode alerts flag series follow drops badge home daily notification'
  )
  const showStreamingSection = showRememberProgress || showEpisodeAlerts
  const showFocusTubeFeature = matchesSearch(
    'features focus tube beta youtube tab channels categories algorithm background refreshing watch progress'
  )
  const showBrowserFeature = matchesSearch(
    'features cinema browser tab web adblock sniffer mpv stream popup links moctale letterboxd hdhub4u'
  )

  const watchedFolderPaths = useMemo(
    () => folders.map((f: any) => `${f.name || ''} ${f.path || ''}`).join(' '),
    [folders]
  )
  const showWatchedFolders = matchesSearch(
    `library watched folders scan media add folder movies series videos path ${watchedFolderPaths}`
  )
  const showDownloadsDir = matchesSearch(
    `library downloads directory location folder path storage drive free total used change open reset default custom magnet torrent direct ${downloadDirInfo?.currentPath || ''}`
  )
  const showDownloadsSection = showDownloadsDir

  const siteNamesText = useMemo(
    () => downloadSites.map((s: any) => `${s.name || ''} ${s.domain || ''} ${s.url || ''}`).join(' '),
    [downloadSites]
  )
  const showDownloadSites = matchesSearch(
    `library download sites domains portals links auto-find manual hdhub4u katmoviehd movies4u ${siteNamesText}`
  )

  const showBackupRestore = matchesSearch(
    'backup restore library focus tube data export import json settings watchlist favorites resumes followed series channels categories'
  )
  const showDangerZone = matchesSearch(
    'backup reset danger zone clear all application data delete permanent factory wipe'
  )

  const showGeneralTab = normalizedSettingsQuery
    ? showApplicationSection
    : (activeSettingsTab === 'all' || activeSettingsTab === 'general')
  const showAppearanceTab = normalizedSettingsQuery
    ? (showThemeSetting || showStudioSection)
    : (activeSettingsTab === 'all' || activeSettingsTab === 'appearance')
  const showStreamingTab = normalizedSettingsQuery
    ? (showStreamingSection || showFocusTubeFeature || showBrowserFeature)
    : (activeSettingsTab === 'all' || activeSettingsTab === 'streaming')
  const showLibraryTab = normalizedSettingsQuery
    ? (showWatchedFolders || showDownloadsSection || showDownloadSites)
    : (activeSettingsTab === 'all' || activeSettingsTab === 'library')
  const showBackupTab = normalizedSettingsQuery
    ? (showBackupRestore || showDangerZone)
    : (activeSettingsTab === 'all' || activeSettingsTab === 'backup')

  const hasVisibleSections =
    showGeneralTab || showAppearanceTab || showStreamingTab || showLibraryTab || showBackupTab
  const matchesProfileSearch = Boolean(
    normalizedSettingsQuery &&
    matchesSearch(`user profile display name avatar picture photo change remove ${userName}`)
  )

  const handlePersistentWindowControlsChange = (enabled: boolean) => {
    setPersistentWindowControls(enabled)
    try {
      localStorage.setItem('mycinema_persistent_window_controls', String(enabled))
    } catch {}
    window.dispatchEvent(new CustomEvent('mycinema_window_controls_changed', { detail: { enabled } }))
  }

  return (
    <div className="settings-page max-w-7xl space-y-6 pb-12">
      <PageHeader
        icon={<SettingsIcon size={22} />}
        title="Settings"
        subtitle="Customize appearance, playback, library, and backups"
      />

      {/* Section Navigation Tabs (Left) & Quick Settings Search (Right) */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div
          role="tablist"
          aria-label="Settings sections"
          className="flex flex-wrap items-center gap-1 rounded-2xl border border-line/10 bg-white p-1.5 shadow-sm dark:border-white/10 dark:bg-[#0d121b]"
        >
          {SETTINGS_TABS.map(tab => {
            const isActive = !normalizedSettingsQuery && activeSettingsTab === tab.id
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => {
                  setSettingsSearchQuery('')
                  setActiveSettingsTab(tab.id)
                }}
                className={`rounded-xl px-3 py-1.5 text-[11px] font-bold tracking-wide transition-all ${
                  isActive
                    ? 'bg-primary text-white shadow-sm'
                    : 'text-text/65 hover:bg-line/5 hover:text-text'
                }`}
              >
                {tab.label}
              </button>
            )
          })}
        </div>

        <div className="cinema-search-box relative w-full lg:w-64 shrink-0">
          <Search size={15} className="cinema-search-icon pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={settingsSearchQuery}
            onChange={(e) => setSettingsSearchQuery(e.target.value)}
            placeholder="Search settings..."
            aria-label="Search settings"
            className="cinema-search-input h-10 w-full rounded-xl border border-line/10 bg-white pl-9 pr-9 text-xs font-bold text-text outline-none shadow-sm transition-all placeholder:text-muted/60 focus:border-primary focus:ring-2 focus:ring-primary/20 dark:border-white/10 dark:bg-[#0d121b]"
          />
          {settingsSearchQuery && (
            <button
              type="button"
              aria-label="Clear settings search"
              onClick={() => setSettingsSearchQuery('')}
              className="cinema-search-clear absolute right-2 top-1/2 -translate-y-1/2 rounded-lg p-1 transition-colors"
            >
              <CloseIcon size={14} />
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 items-start gap-8 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0 space-y-10">
          {!hasVisibleSections && !matchesProfileSearch && (
            <div className={`${panelClass} flex flex-col items-center justify-center gap-3 p-12 text-center`}>
              <Search size={28} className="text-muted/50" />
              <div className="space-y-1">
                <h3 className="text-base font-bold text-text">No matching settings found</h3>
                <p className="text-xs text-muted">Try searching for &ldquo;fullscreen&rdquo;, &ldquo;mpv&rdquo;, &ldquo;shader&rdquo;, &ldquo;downloads&rdquo;, or &ldquo;backup&rdquo;.</p>
              </div>
              <button
                type="button"
                onClick={() => setSettingsSearchQuery('')}
                className="mt-1 rounded-xl border border-line/15 bg-surface px-4 py-2 text-[11px] font-bold uppercase tracking-wider text-text hover:bg-line/5"
              >
                Clear Search
              </button>
            </div>
          )}

          {showGeneralTab && (
          <>
          <section>
            <h3 className={sectionTitleClass}>Application</h3>
          <div className={`${panelClass} divide-y divide-white/[0.06]`}>
            {showFullscreenSetting && (
            <div className="flex items-center justify-between gap-6 p-6">
              <div className="flex items-center gap-4 min-w-0">
                <div className={iconBoxClass}>
                  <Maximize2 size={17} />
                </div>
                <div className="min-w-0">
                  <h4 className="text-xs font-black text-white uppercase tracking-tight">Open in Fullscreen</h4>
                  <p className="mt-0.5 text-[11px] font-medium leading-4 text-white/60">
                    Launch MyCinema in the immersive F11-style fullscreen mode and show lightweight fullscreen controls.
                  </p>
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={launchFullscreen}
                onClick={() => handleLaunchFullscreenChange(!launchFullscreen)}
                className={`settings-switch relative h-6 w-11 flex-shrink-0 rounded-full border transition-all ${
                  launchFullscreen
                    ? 'border-red-500/50 bg-red-600 shadow-lg shadow-red-950/30'
                    : 'border-white/10 bg-white/5'
                }`}
              >
                <span
                  className={`absolute top-1 h-4 w-4 rounded-full bg-white shadow-lg transition-all ${
                    launchFullscreen ? 'left-6' : 'left-1'
                  }`}
                />
              </button>
            </div>
            )}

            {showAlwaysControlsSetting && (
            <div className="flex items-center justify-between gap-6 p-6">
              <div className="flex items-center gap-4 min-w-0">
                <div className={iconBoxClass}>
                  <PanelTop size={17} />
                </div>
                <div className="min-w-0">
                  <h4 className="text-xs font-black text-white uppercase tracking-tight">Always Show Fullscreen Controls</h4>
                  <p className="mt-0.5 text-[11px] font-medium leading-4 text-white/60">
                    Keep the slim top-right minimize, exit fullscreen, and close controls pinned instead of revealing only on corner hover.
                  </p>
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={persistentWindowControls}
                onClick={() => handlePersistentWindowControlsChange(!persistentWindowControls)}
                className={`settings-switch relative h-6 w-11 flex-shrink-0 rounded-full border transition-all ${
                  persistentWindowControls
                    ? 'border-red-500/50 bg-red-600 shadow-lg shadow-red-950/30'
                    : 'border-white/10 bg-white/5'
                }`}
              >
                <span
                  className={`absolute top-1 h-4 w-4 rounded-full bg-white shadow-lg transition-all ${
                    persistentWindowControls ? 'left-6' : 'left-1'
                  }`}
                />
              </button>
            </div>
            )}

            {showMpvSetting && (
            <div className="flex items-center justify-between gap-6 p-6">
              <div className="flex items-center gap-4 min-w-0">
                <div className={iconBoxClass}>
                  <Film size={17} />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h4 className="text-xs font-black text-white uppercase tracking-tight">Dedicated GPU Movie Engine (MPV)</h4>
                    <span className={`rounded-full px-2 py-0.5 text-[9px] font-black uppercase tracking-wider ${
                      moviePlayerEngine === 'mpv' && mpvAvailable === true
                        ? 'bg-emerald-500/15 border border-emerald-500/30 text-emerald-400'
                        : 'bg-white/5 border border-white/10 text-white/40'
                    }`}>
                      {mpvAvailable === null ? 'Checking…' : mpvAvailable ? (moviePlayerEngine === 'mpv' ? 'Active' : 'Browser Fallback') : 'Unavailable'}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[11px] font-medium leading-4 text-white/60">
                    Plays movies &amp; series with hardware HEVC 10-bit (x265), DTS/EAC3 audio, and D3D11VA GPU acceleration in an isolated engine so FocusTube stays buffer-free.
                  </p>
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={moviePlayerEngine === 'mpv'}
                disabled={mpvAvailable !== true}
                onClick={async () => {
                  const next = moviePlayerEngine === 'mpv' ? 'chromium' : 'mpv'
                  setMoviePlayerEngine(next)
                  try {
                    await window.api.setMoviePlayerEngine(next)
                  } catch {
                    setMoviePlayerEngine(moviePlayerEngine)
                  }
                }}
                className={`settings-switch relative h-6 w-11 flex-shrink-0 rounded-full border transition-all disabled:opacity-40 ${
                  moviePlayerEngine === 'mpv' && mpvAvailable
                    ? 'border-red-500/50 bg-red-600 shadow-lg shadow-red-950/30'
                    : 'border-white/10 bg-white/5'
                }`}
              >
                <span
                  className={`absolute top-1 h-4 w-4 rounded-full bg-white shadow-lg transition-all ${
                    moviePlayerEngine === 'mpv' && mpvAvailable ? 'left-6' : 'left-1'
                  }`}
                />
              </button>
            </div>
            )}
          </div>
        </section>
        </>
        )}

        {showAppearanceTab && (
        <>
        {showThemeSetting && (
        <section>
          <h3 className={sectionTitleClass}>Appearance</h3>
          <div className={`${panelClass} flex items-center justify-between gap-6 p-6`}>
            <div className="flex items-center gap-4 min-w-0">
              <div className={iconBoxClass}>
                {theme === 'light' ? (
                  <Sun size={17} />
                ) : (
                  <Moon size={17} />
                )}
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h4 className="text-xs font-black text-white uppercase tracking-tight">Theme</h4>
                  <kbd className="rounded-md border border-white/10 bg-white/[0.05] px-1.5 py-0.5 text-[9px] font-bold tracking-wider text-white/45">
                    Ctrl+Shift+T
                  </kbd>
                </div>
                <p className="mt-0.5 text-[11px] font-medium leading-4 text-white/35">
                  {theme === 'light'
                    ? 'Warm paper light theme — soft, calm and easy on the eyes.'
                    : 'Deep cinematic dark theme — the classic MyCinema look.'}
                </p>
              </div>
            </div>
            <div className="theme-seg" data-theme={theme} role="group" aria-label="Theme">
              <span className="theme-seg-thumb" data-side={theme} aria-hidden="true" />
              <button
                type="button"
                data-kind="dark"
                data-active={theme === 'dark'}
                onClick={() => setTheme('dark')}
                aria-pressed={theme === 'dark'}
              >
                <Moon size={13} />
                Dark
              </button>
              <button
                type="button"
                data-kind="light"
                data-active={theme === 'light'}
                onClick={() => setTheme('light')}
                aria-pressed={theme === 'light'}
              >
                <Sun size={13} />
                Light
              </button>
            </div>
          </div>
        </section>
        )}

        {showStudioSection && (
        <section>
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-3">
            <div>
              <h3 className={sectionTitleClass}>Atmospheric Cinematic Studio</h3>
              <p className="text-[11px] font-medium text-slate-500 dark:text-white/40">
                Customizable luminescence, halo ambient backlights, and interactive UI color palettes.
              </p>
            </div>
            {/* Quick Actions (Reset) */}
            <div className="flex items-center gap-2 self-start sm:self-auto">
              <button
                type="button"
                onClick={resetToDefaults}
                className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-3 py-1.5 text-[10px] font-black uppercase tracking-widest text-slate-700 dark:text-white/70 transition-all hover:bg-white/10 hover:text-white"
                title="Reset to classic MyCinema defaults"
              >
                <RotateCcw size={12} />
                Reset Defaults
              </button>
            </div>
          </div>

          <div className={`${panelClass} p-6 sm:p-7 space-y-6`}>
            {/* Master Studio Enable / Disable Switch */}
            {showStudioMaster && (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-4 sm:p-5 rounded-2xl border border-white/10 bg-white/[0.04] dark:bg-white/[0.03] backdrop-blur-md">
              <div className="flex items-center gap-4 min-w-0">
                <div
                  className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl transition-all shadow-md ${
                    atmosphericStudioEnabled
                      ? 'bg-primary/20 text-primary border border-primary/30'
                      : 'bg-white/5 text-white/40 border border-white/10'
                  }`}
                >
                  <Sparkles size={22} style={atmosphericStudioEnabled ? { color: contrastAccentHex } : undefined} />
                </div>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h4 className="text-sm font-black text-slate-900 dark:text-white tracking-tight">
                      Atmospheric Studio Master Control
                    </h4>
                    <span
                      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[9px] font-black uppercase tracking-wider ${
                        atmosphericStudioEnabled
                          ? 'bg-emerald-500/15 border border-emerald-500/30 text-emerald-400'
                          : 'bg-slate-500/15 border border-slate-500/30 text-slate-400'
                      }`}
                    >
                      {atmosphericStudioEnabled ? `Active (${currentAccent.name})` : 'Turned Off (Classic Mode)'}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] font-medium leading-4 text-slate-500 dark:text-white/40 max-w-xl">
                    {atmosphericStudioEnabled
                      ? 'Atmospheric backlighting, responsive halo orbs, and interactive color accents are active throughout MyCinema.'
                      : 'Atmospheric Studio is turned off. MyCinema runs in authentic classic mode with zero ambient luminescence, clean dark cinema contrast, and default signature crimson buttons.'}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-3 self-end sm:self-center shrink-0">
                <span className="text-[11px] font-bold text-slate-500 dark:text-white/40 uppercase tracking-wider">
                  {atmosphericStudioEnabled ? 'Studio Enabled' : 'Studio Disabled'}
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={atmosphericStudioEnabled}
                  onClick={() => setAtmosphericStudioEnabled(!atmosphericStudioEnabled)}
                  className={`settings-switch relative inline-flex h-7 w-12 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                    atmosphericStudioEnabled ? 'bg-primary shadow-lg shadow-primary/30' : 'bg-white/10'
                  }`}
                  title={atmosphericStudioEnabled ? 'Turn off Atmospheric Cinematic Studio' : 'Turn on Atmospheric Cinematic Studio'}
                >
                  <span
                    className={`pointer-events-none inline-block h-6 w-6 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${
                      atmosphericStudioEnabled ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>
            </div>
            )}

            {/* When Studio is Turned Off: Informative Classic State Card */}
            {!atmosphericStudioEnabled && showStudioMaster && (
              <div className="p-6 rounded-2xl border border-white/5 bg-white/[0.02] text-center space-y-2">
                <div className="inline-flex h-11 w-11 items-center justify-center rounded-2xl bg-white/5 text-white/40 mb-1 border border-white/5">
                  <Palette size={20} />
                </div>
                <h5 className="text-xs font-black uppercase tracking-wider text-slate-800 dark:text-white/70">
                  Classic MyCinema Experience Active
                </h5>
                <p className="text-[11px] text-slate-500 dark:text-white/40 max-w-md mx-auto leading-relaxed">
                  Atmospheric backlights and ambient color washes are completely turned off. Flip the switch above whenever you want to re-enable custom ambient themes, halo glows, and interactive accents.
                </p>
              </div>
            )}

            {/* When Studio is Enabled: Beautifully Grouped Sections */}
            {atmosphericStudioEnabled && (
              <>
                {/* ═══════════════════════════════════════════════════════════ */}
                {/* CATEGORY 1: AMBIENT LIGHTING & LUMINESCENCE (HALO GLOW)   */}
                {/* ═══════════════════════════════════════════════════════════ */}
                {showAmbientCategory1 && (
                <div className="space-y-5 pt-1 settings-divider">
                  <div className="flex items-center gap-2">
                    <Sparkles size={16} style={{ color: contrastAccentHex }} />
                    <h4 className="text-xs font-black uppercase tracking-[0.16em] text-slate-800 dark:text-white/80">
                      1. Ambient Lighting & Luminescence
                    </h4>
                  </div>

                  {/* 1.1 Signature Illumination Tint (12 Curated Colors) */}
                  {showAmbientPalette && (
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="ambient-label-title text-[10px] font-black uppercase tracking-[0.18em] text-white/50">
                        Signature Illumination Tint
                      </span>
                      <span className="ambient-label-sub text-[11px] font-bold text-white/40">12 Curated Cinema Shades</span>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-2.5">
                      {ACCENT_PALETTE.map((item) => {
                        const isActive = accent === item.id
                        return (
                          <button
                            key={item.id}
                            type="button"
                            data-active={isActive}
                            onClick={() => setAccent(item.id)}
                            className={`accent-tint-card group relative flex flex-col items-start rounded-2xl p-3 border transition-all text-left ${
                              isActive
                                ? 'border-white/40 bg-white/[0.08] shadow-xl'
                                : 'border-white/5 bg-white/[0.02] hover:border-white/20 hover:bg-white/[0.05]'
                            }`}
                            style={
                              isActive
                                ? {
                                    boxShadow: `0 4px 20px rgb(${item.rgb} / 0.35), inset 0 1px 0 rgba(255, 255, 255, 0.15)`,
                                    borderColor: item.hex,
                                  }
                                : undefined
                            }
                          >
                            <div className="flex items-center justify-between w-full mb-2">
                              <div
                                className="h-6 w-6 rounded-full flex items-center justify-center transition-transform group-hover:scale-110 shadow-md"
                                style={{
                                  backgroundColor: item.hex,
                                  boxShadow: `0 0 12px rgb(${item.rgb} / 0.6)`,
                                }}
                              >
                                {isActive && <Check size={13} className="text-white stroke-[3]" />}
                              </div>
                              {isActive && (
                                <span
                                  className="h-1.5 w-1.5 rounded-full"
                                  style={{ backgroundColor: item.hex }}
                                />
                              )}
                            </div>
                            <span className="tint-name text-[11px] font-black text-white truncate w-full">{item.name}</span>
                            <span className="tint-sub text-[9px] font-medium text-white/35 truncate w-full">{item.subtitle}</span>
                          </button>
                        )
                      })}
                    </div>
                  </div>
                  )}

                  {/* 1.2 Atmospheric Halo Intensity (4 Presets) */}
                  {showHaloIntensity && (
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="ambient-label-title text-[10px] font-black uppercase tracking-[0.18em] text-white/50">
                        Atmospheric Halo Intensity
                      </span>
                      <span className="ambient-label-sub text-[11px] font-bold text-white/40">{currentHaloPreset.label}</span>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                      {HALO_INTENSITY_PRESETS.map((preset) => {
                        const isActive = haloIntensity === preset.id
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            data-active={isActive}
                            onClick={() => setHaloIntensity(preset.id)}
                            className={`halo-preset-btn relative flex flex-col items-center justify-center rounded-2xl py-3 px-4 border text-center transition-all ${
                              isActive
                                ? 'text-white border-white/30 bg-white/[0.08] shadow-lg'
                                : 'text-white/50 border-white/5 bg-white/[0.02] hover:bg-white/[0.05] hover:text-white'
                            }`}
                            style={
                              isActive
                                ? {
                                    borderColor: currentAccent.hex,
                                    boxShadow: `0 4px 18px rgb(${currentAccent.rgb} / 0.25)`,
                                  }
                                : undefined
                            }
                          >
                            <span className="text-xs font-black uppercase tracking-wider">{preset.label}</span>
                            <span className="preset-sub text-[9px] font-medium text-white/35 mt-0.5">{preset.sublabel}</span>
                          </button>
                        )
                      })}
                    </div>
                  </div>
                  )}

                  {/* 1.3 Fine-Tuning Controls (Diffusion & Chroma Sliders in 2-Column Grid) */}
                  {(showHaloDiffusion || showHaloChroma) && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {/* Diffusion Radius */}
                    {showHaloDiffusion && (
                    <div className="space-y-2 p-3.5 rounded-2xl border border-white/5 bg-white/[0.02]">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-1.5">
                          <span className="ambient-label-title text-[10px] font-black uppercase tracking-[0.18em] text-white/50">
                            Diffusion Radius
                          </span>
                          <span className="ambient-label-sub text-[10px] font-medium text-white/30">(Spread)</span>
                        </div>
                        <span
                          className="rounded-lg px-2 py-0.5 text-xs font-black"
                          style={{
                            backgroundColor: theme === 'light' ? `rgb(${currentAccent.rgb} / 0.12)` : `rgb(${currentAccent.rgb} / 0.15)`,
                            color: contrastAccentHex,
                            border: `1px solid rgb(${currentAccent.rgb} / ${theme === 'light' ? '0.35' : '0.3'})`,
                          }}
                        >
                          {haloDiffusion}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={50}
                        max={250}
                        step={5}
                        value={haloDiffusion}
                        disabled={haloIntensity === 'stealth'}
                        onChange={(e) => setHaloDiffusion(Number(e.target.value))}
                        className="atmosphere-slider"
                        style={{
                          background: `linear-gradient(to right, rgb(${currentAccent.rgb}) 0%, rgb(${currentAccent.rgb}) ${
                            ((haloDiffusion - 50) / 200) * 100
                          }%, ${theme === 'light' ? 'rgba(0,0,0,0.08)' : 'rgba(255,255,255,0.08)'} ${((haloDiffusion - 50) / 200) * 100}%, ${theme === 'light' ? 'rgba(0,0,0,0.08)' : 'rgba(255,255,255,0.08)'} 100%)`,
                        }}
                      />
                      <div className="ambient-label-sub flex items-center justify-between text-[9px] font-bold text-white/30 px-1">
                        <span>Focused (50%)</span>
                        <span>Theater (100%)</span>
                        <span>Bleed (250%)</span>
                      </div>
                    </div>
                    )}

                    {/* Chroma Vibrancy */}
                    {showHaloChroma && (
                    <div className="space-y-2 p-3.5 rounded-2xl border border-white/5 bg-white/[0.02]">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-1.5">
                          <span className="ambient-label-title text-[10px] font-black uppercase tracking-[0.18em] text-white/50">
                            Chroma Vibrancy
                          </span>
                          <span className="ambient-label-sub text-[10px] font-medium text-white/30">(Richness)</span>
                        </div>
                        <span
                          className="rounded-lg px-2 py-0.5 text-xs font-black"
                          style={{
                            backgroundColor: theme === 'light' ? `rgb(${currentAccent.rgb} / 0.12)` : `rgb(${currentAccent.rgb} / 0.15)`,
                            color: contrastAccentHex,
                            border: `1px solid rgb(${currentAccent.rgb} / ${theme === 'light' ? '0.35' : '0.3'})`,
                          }}
                        >
                          {haloChroma}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={50}
                        max={250}
                        step={5}
                        value={haloChroma}
                        disabled={haloIntensity === 'stealth'}
                        onChange={(e) => setHaloChroma(Number(e.target.value))}
                        className="atmosphere-slider"
                        style={{
                          background: `linear-gradient(to right, rgb(${currentAccent.rgb}) 0%, rgb(${currentAccent.rgb}) ${
                            ((haloChroma - 50) / 200) * 100
                          }%, ${theme === 'light' ? 'rgba(0,0,0,0.08)' : 'rgba(255,255,255,0.08)'} ${((haloChroma - 50) / 200) * 100}%, ${theme === 'light' ? 'rgba(0,0,0,0.08)' : 'rgba(255,255,255,0.08)'} 100%)`,
                        }}
                      />
                      <div className="ambient-label-sub flex items-center justify-between text-[9px] font-bold text-white/30 px-1">
                        <span>Pastel (50%)</span>
                        <span>Cinema (100%)</span>
                        <span>Hyper (250%)</span>
                      </div>
                    </div>
                    )}
                  </div>
                  )}

                  {/* 1.4 Dynamic Fluid Light (Native WebGL) */}
                  {showFluidAmbient && (
                  <>
                  <div className="flex items-center justify-between gap-6 p-4 rounded-2xl border border-white/5 bg-white/[0.02]">
                    <div className="flex items-center gap-3.5 min-w-0">
                      <div className={iconBoxClass}>
                        <Waves size={17} style={{ color: contrastAccentHex }} />
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <h5 className="text-xs font-black text-white uppercase tracking-tight">
                            Dynamic Fluid Light
                          </h5>
                          <span
                            className="inline-flex items-center rounded-md border border-cyan-400/30 bg-cyan-400/10 px-1.5 py-0.5 text-[8px] font-black uppercase tracking-wider text-cyan-300"
                          >
                            Native WebGL · Zero-Lag
                          </span>
                        </div>
                        <p className="mt-0.5 text-[11px] font-medium leading-4 text-white/35">
                          Real-time silk mesh wave lighting shader. Runs at zero-lag 30 FPS virtual buffer and auto-sleeps during video playback.
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={fluidAmbient}
                      onClick={() => setFluidAmbient(!fluidAmbient)}
                      className={`settings-switch relative inline-flex h-6 w-11 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                        fluidAmbient ? 'bg-primary' : 'bg-white/10'
                      }`}
                      title={fluidAmbient ? 'Switch to Classic Atmospheric Orbs' : 'Enable Dynamic Fluid Light Shader'}
                    >
                      <span
                        className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${
                          fluidAmbient ? 'translate-x-5' : 'translate-x-0'
                        }`}
                      />
                    </button>
                  </div>

                  {/* 1.4.1 Dynamic Fluid Light Style Selector */}
                  {fluidAmbient && (
                    <div className="p-4 rounded-2xl border border-white/5 bg-white/[0.015]">
                      <div className="flex items-center justify-between mb-3">
                        <div className="flex items-center gap-2">
                          <span className="text-[11px] font-black uppercase tracking-wider text-white/60">
                            Fluid Shader Style
                          </span>
                          <kbd className="rounded-md border border-white/10 bg-white/[0.05] px-1.5 py-0.5 text-[9px] font-bold tracking-wider text-white/45">
                            Ctrl+Shift+A
                          </kbd>
                        </div>
                        <span className="text-[10px] font-medium text-white/35">
                          Instant live preview
                        </span>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
                        {FLUID_AMBIENT_STYLES.map((styleOpt) => {
                          const isSelected = fluidAmbientStyle === styleOpt.id
                          return (
                            <button
                              key={styleOpt.id}
                              type="button"
                              onClick={() => setFluidAmbientStyle(styleOpt.id)}
                              className={`text-left px-3 py-2.5 rounded-xl border transition-all duration-200 ${
                                isSelected
                                  ? 'border-primary/60 bg-primary/15 shadow-sm'
                                  : 'border-white/5 bg-white/[0.02] hover:bg-white/[0.05] hover:border-white/15'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-1.5">
                                <span
                                  className={`text-[11px] font-bold tracking-tight truncate ${
                                    isSelected ? 'text-white' : 'text-white/75'
                                  }`}
                                >
                                  {styleOpt.name}
                                </span>
                                {isSelected && (
                                  <span
                                    className="h-1.5 w-1.5 rounded-full flex-shrink-0"
                                    style={{ backgroundColor: contrastAccentHex }}
                                  />
                                )}
                              </div>
                              <p className="mt-0.5 text-[10px] leading-3.5 text-white/40 truncate">
                                {styleOpt.subtitle}
                              </p>
                            </button>
                          )
                        })}
                      </div>
                    </div>
                  )}
                  </>
                  )}

                  {/* 1.5 Organic Breathing Pulse */}
                  {showHaloBreathing && (
                  <div className="flex items-center justify-between gap-6 p-4 rounded-2xl border border-white/5 bg-white/[0.02]">
                    <div className="flex items-center gap-3.5 min-w-0">
                      <div className={iconBoxClass}>
                        <Wind size={17} style={{ color: contrastAccentHex }} />
                      </div>
                      <div className="min-w-0">
                        <h5 className="text-xs font-black text-white uppercase tracking-tight">
                          Organic Breathing Pulse
                        </h5>
                        <p className="mt-0.5 text-[11px] font-medium leading-4 text-white/35">
                          {fluidAmbient
                            ? 'Paused automatically while Dynamic Fluid Light is enabled (applies to classic ambient halo orbs).'
                            : haloIntensity === 'stealth'
                              ? 'Inactive while Halo Intensity is set to Stealth (orbs are hidden).'
                              : 'Slow 12-second gentle living pulse for the classic ambient halo orbs across the application.'}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={haloBreathing}
                      disabled={fluidAmbient || haloIntensity === 'stealth'}
                      onClick={() => setHaloBreathing(!haloBreathing)}
                      className={`settings-switch relative inline-flex h-6 w-11 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none disabled:cursor-not-allowed disabled:opacity-40 ${
                        haloBreathing ? 'bg-primary' : 'bg-white/10'
                      }`}
                    >
                      <span
                        className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${
                          haloBreathing ? 'translate-x-5' : 'translate-x-0'
                        }`}
                      />
                    </button>
                  </div>
                  )}
                </div>
                )}

                {/* ═══════════════════════════════════════════════════════════ */}
                {/* CATEGORY 2: UI CONTROLS & INTERACTIVE ACCENTS             */}
                {/* ═══════════════════════════════════════════════════════════ */}
                {showAmbientCategory2 && (
                <div className="space-y-4 pt-3 border-t border-white/5 settings-divider">
                  <div className="flex items-center gap-2">
                    <Sliders size={16} style={{ color: contrastAccentHex }} />
                    <h4 className="text-xs font-black uppercase tracking-[0.16em] text-slate-800 dark:text-white/80">
                      2. UI Controls & Interactive Accents
                    </h4>
                  </div>

                  {/* 2.1 UI Buttons & Controls Palette */}
                  {showButtonPalette && (
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="ambient-label-title text-[10px] font-black uppercase tracking-[0.18em] text-white/50">
                        Buttons & Controls Palette
                      </span>
                      <span
                        className="rounded-lg px-2.5 py-0.5 text-xs font-black uppercase tracking-wider"
                        style={{
                          backgroundColor: theme === 'light' ? `rgb(${activeButtonAccent.rgb} / 0.12)` : `rgb(${activeButtonAccent.rgb} / 0.15)`,
                          color: contrastAccentHex,
                          border: `1px solid rgb(${activeButtonAccent.rgb} / ${theme === 'light' ? '0.35' : '0.3'})`,
                        }}
                      >
                        {buttonAccentMode === 'signature'
                          ? 'Signature Crimson Red'
                          : buttonAccentMode === 'custom'
                            ? `Custom (${activeButtonAccent.name})`
                            : `Adaptive (${currentAccent.name})`}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      {/* Option A: Adaptive Ambient */}
                      <button
                        type="button"
                        onClick={() => setButtonAccentMode('adaptive')}
                        className={`halo-preset-btn relative flex flex-col items-start rounded-2xl p-3.5 border text-left transition-all ${
                          buttonAccentMode === 'adaptive'
                            ? 'border-white/40 bg-white/[0.08] shadow-lg'
                            : 'border-white/5 bg-white/[0.02] hover:bg-white/[0.05]'
                        }`}
                        style={
                          buttonAccentMode === 'adaptive'
                            ? {
                                borderColor: currentAccent.hex,
                                boxShadow: `0 4px 18px rgb(${currentAccent.rgb} / 0.25)`,
                              }
                            : undefined
                        }
                      >
                        <div className="flex items-center justify-between w-full mb-1.5">
                          <span className="text-xs font-black uppercase tracking-wider text-white">Adaptive Ambient</span>
                          <span
                            className="h-3 w-3 rounded-full shadow-sm"
                            style={{ backgroundColor: currentAccent.hex }}
                          />
                        </div>
                        <span className="preset-sub text-[10px] font-medium text-white/40">
                          Buttons automatically match your ambient lighting tint.
                        </span>
                      </button>

                      {/* Option B: Classic Cinema Crimson */}
                      <button
                        type="button"
                        onClick={() => setButtonAccentMode('signature')}
                        className={`halo-preset-btn relative flex flex-col items-start rounded-2xl p-3.5 border text-left transition-all ${
                          buttonAccentMode === 'signature'
                            ? 'border-white/40 bg-white/[0.08] shadow-lg'
                            : 'border-white/5 bg-white/[0.02] hover:bg-white/[0.05]'
                        }`}
                        style={
                          buttonAccentMode === 'signature'
                            ? {
                                borderColor: '#e50914',
                                boxShadow: '0 4px 18px rgba(229, 9, 20, 0.3)',
                              }
                            : undefined
                        }
                      >
                        <div className="flex items-center justify-between w-full mb-1.5">
                          <span className="text-xs font-black uppercase tracking-wider text-white">Classic Crimson</span>
                          <span className="h-3 w-3 rounded-full bg-[#e50914] shadow-sm shadow-red-500/50" />
                        </div>
                        <span className="preset-sub text-[10px] font-medium text-white/40">
                          Lock all buttons to signature Netflix red while ambient glows freely.
                        </span>
                      </button>

                      {/* Option C: Independent Custom Accent */}
                      <button
                        type="button"
                        onClick={() => setButtonAccentMode('custom')}
                        className={`halo-preset-btn relative flex flex-col items-start rounded-2xl p-3.5 border text-left transition-all ${
                          buttonAccentMode === 'custom'
                            ? 'border-white/40 bg-white/[0.08] shadow-lg'
                            : 'border-white/5 bg-white/[0.02] hover:bg-white/[0.05]'
                        }`}
                        style={
                          buttonAccentMode === 'custom'
                            ? {
                                borderColor: activeButtonAccent.hex,
                                boxShadow: `0 4px 18px rgb(${activeButtonAccent.rgb} / 0.25)`,
                              }
                            : undefined
                        }
                      >
                        <div className="flex items-center justify-between w-full mb-1.5">
                          <span className="text-xs font-black uppercase tracking-wider text-white">Independent Custom</span>
                          <span
                            className="h-3 w-3 rounded-full shadow-sm"
                            style={{ backgroundColor: activeButtonAccent.hex }}
                          />
                        </div>
                        <span className="preset-sub text-[10px] font-medium text-white/40">
                          Select an independent color for buttons and controls.
                        </span>
                      </button>
                    </div>

                    {/* Mini Color Picker when buttonAccentMode === 'custom' */}
                    {buttonAccentMode === 'custom' && (
                      <div className="p-3.5 rounded-2xl border border-white/10 bg-black/30 backdrop-blur-md space-y-2 animate-in fade-in zoom-in-95 duration-200">
                        <span className="text-[10px] font-black uppercase tracking-widest text-white/50 block">
                          Choose Button Accent Color:
                        </span>
                        <div className="flex flex-wrap gap-2">
                          {ACCENT_PALETTE.map((item) => {
                            const isSelected = customButtonAccent === item.id
                            return (
                              <button
                                key={item.id}
                                type="button"
                                onClick={() => setCustomButtonAccent(item.id)}
                                title={`${item.name} (${item.subtitle})`}
                                className={`flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 border text-left transition-all ${
                                  isSelected
                                    ? 'border-white bg-white/15 text-white shadow-md'
                                    : 'border-white/5 bg-white/[0.03] text-white/50 hover:bg-white/[0.08] hover:text-white'
                                }`}
                              >
                                <span className="h-3 w-3 rounded-full shrink-0" style={{ backgroundColor: item.hex }} />
                                <span className="text-[10px] font-bold">{item.name}</span>
                              </button>
                            )
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                  )}

                  {/* 2.2 Focus Tube Brand Lock */}
                  {showFtBrandLock && (
                  <div className="flex items-center justify-between gap-6 p-4 rounded-2xl border border-white/5 bg-white/[0.02]">
                    <div className="flex items-center gap-3.5 min-w-0">
                      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-red-600/15 border border-red-500/30 text-red-500 shadow-md">
                        <Play size={16} fill="currentColor" />
                      </div>
                      <div className="min-w-0">
                        <h5 className="text-xs font-black text-white uppercase tracking-tight flex items-center gap-2">
                          Focus Tube Brand Lock
                          <span className="inline-flex items-center rounded-full bg-red-500/15 border border-red-500/30 px-2 py-0.2 text-[9px] font-black uppercase tracking-wider text-red-400">
                            YouTube Red
                          </span>
                        </h5>
                        <p className="mt-0.5 text-[11px] font-medium leading-4 text-white/35">
                          Locks Focus Tube feeds, subscription pills, and player overlays to authentic YouTube Red and neutral styling.
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={ftBrandLock}
                      onClick={() => setFtBrandLock(!ftBrandLock)}
                      className={`settings-switch relative inline-flex h-6 w-11 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                        ftBrandLock ? 'bg-primary' : 'bg-white/10'
                      }`}
                    >
                      <span
                        className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${
                          ftBrandLock ? 'translate-x-5' : 'translate-x-0'
                        }`}
                      />
                    </button>
                  </div>
                  )}
                </div>
                )}
              </>
            )}
          </div>
        </section>
        )}
        </>
        )}

        {showStreamingTab && (
        <>
        {showStreamingSection && (
        <section>
          <h3 className={sectionTitleClass}>Streaming</h3>
          <div className={panelClass}>
            {showRememberProgress && (
            <div className="flex items-center justify-between gap-6 p-6">
              <div className="flex items-center gap-4 min-w-0">
                <div className={iconBoxClass}>
                  <Wifi size={17} />
                </div>
                <div className="min-w-0">
                  <h4 className="text-xs font-black text-white uppercase tracking-tight">Remember Online Progress</h4>
                  <p className="mt-0.5 text-[11px] font-medium leading-4 text-white/35">
                    Resume streamed movies and episodes from where you left off, right from Home. Positions stay on this device only — turn off to stay fully offline.
                  </p>
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={rememberOnlineProgress}
                onClick={() => handleRememberOnlineProgressChange(!rememberOnlineProgress)}
                className={`settings-switch relative h-6 w-11 flex-shrink-0 rounded-full border transition-all ${
                  rememberOnlineProgress
                    ? 'border-red-500/50 bg-red-600 shadow-lg shadow-red-950/30'
                    : 'border-white/10 bg-white/5'
                }`}
              >
                <span
                  className={`absolute top-1 h-4 w-4 rounded-full bg-white shadow-lg transition-all ${
                    rememberOnlineProgress ? 'left-6' : 'left-1'
                  }`}
                />
              </button>
            </div>
            )}
            {showRememberProgress && showEpisodeAlerts && (
            <div className="border-t border-white/5 settings-divider" />
            )}
            {showEpisodeAlerts && (
            <div className="flex items-center justify-between gap-6 p-6">
              <div className="flex items-center gap-4 min-w-0">
                <div className={iconBoxClass}>
                  <Bell size={17} />
                </div>
                <div className="min-w-0">
                  <h4 className="text-xs font-black text-white uppercase tracking-tight">New Episode Alerts</h4>
                  <p className="mt-0.5 text-[11px] font-medium leading-4 text-white/35">
                    Flag series you follow when a new episode drops — with a badge on Home and a heads-up here. Checked at most once a day, on this device only.
                  </p>
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={notifyNewEpisodes}
                onClick={() => handleNotifyNewEpisodesChange(!notifyNewEpisodes)}
                className={`settings-switch relative h-6 w-11 flex-shrink-0 rounded-full border transition-all ${
                  notifyNewEpisodes
                    ? 'border-red-500/50 bg-red-600 shadow-lg shadow-red-950/30'
                    : 'border-white/10 bg-white/5'
                }`}
              >
                <span
                  className={`absolute top-1 h-4 w-4 rounded-full bg-white shadow-lg transition-all ${
                    notifyNewEpisodes ? 'left-6' : 'left-1'
                  }`}
                />
              </button>
            </div>
            )}
          </div>
        </section>
        )}

        {(showFocusTubeFeature || showBrowserFeature) && (
        <section>
          <h3 className={sectionTitleClass}>Features</h3>
          <div data-tour="settings-focustube" className={`${panelClass} divide-y divide-white/5`}>
            {showFocusTubeFeature && (
            <div className="flex items-center justify-between gap-6 p-6">
              <div className="flex items-center gap-4 min-w-0">
                <div className={iconBoxClass}>
                  <FocusTubeIcon size={17} />
                </div>
                <div className="min-w-0">
                  <h4 className="text-xs font-black text-white uppercase tracking-tight flex items-center gap-2">Focus Tube
                    <span
                      title="Focus Tube is in beta — some things may still change"
                      className="inline-flex items-center rounded border border-amber-300/20 bg-amber-400/10 px-1 py-[1px] text-[8px] font-bold uppercase leading-none tracking-[0.08em] text-amber-200/90"
                    >
                      Beta
                    </span>
                  </h4>
                  <p className="mt-0.5 text-[11px] font-medium leading-4 text-white/35">
                    A YouTube tab driven by your own channels and categories instead of an algorithm. Turn it off to hide
                    the tab and stop all background refreshing. Nothing is deleted — your categories, channels and watch
                    progress are still here when you switch it back on.
                  </p>
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={focusTubeEnabled}
                aria-label="Enable Focus Tube"
                onClick={() => handleFocusTubeChange(!focusTubeEnabled)}
                className={`settings-switch relative h-6 w-11 flex-shrink-0 rounded-full border transition-all ${
                  focusTubeEnabled
                    ? 'border-red-500/50 bg-red-600 shadow-lg shadow-red-950/30'
                    : 'border-white/10 bg-white/5'
                }`}
              >
                <span
                  className={`absolute top-1 h-4 w-4 rounded-full bg-white shadow-lg transition-all ${
                    focusTubeEnabled ? 'left-6' : 'left-1'
                  }`}
                />
              </button>
            </div>
            )}

            {showBrowserFeature && (
            <>
            <div className="flex items-center justify-between gap-6 p-6">
              <div className="flex items-center gap-4 min-w-0">
                <div className={iconBoxClass}>
                  <Compass size={17} className="text-cyan-400" />
                </div>
                <div className="min-w-0">
                  <h4 className="text-xs font-black text-white uppercase tracking-tight">Cinema Browser Tab</h4>
                  <p className="mt-0.5 text-[11px] font-medium leading-4 text-white/35">
                    Built-in multi-tab web workspace with Ghostery adblock shield, media stream sniffer (Play in MPV),
                    TMDB library matching, and automatic tab memory hibernation.
                  </p>
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={browserTabEnabled}
                aria-label="Enable Cinema Browser Tab"
                onClick={() => void handleBrowserTabChange(!browserTabEnabled)}
                className={`settings-switch relative h-6 w-11 flex-shrink-0 rounded-full border transition-all ${
                  browserTabEnabled
                    ? 'border-cyan-500/50 bg-cyan-600 shadow-lg shadow-cyan-950/30'
                    : 'border-white/10 bg-white/5'
                }`}
              >
                <span
                  className={`absolute top-1 h-4 w-4 rounded-full bg-white shadow-lg transition-all ${
                    browserTabEnabled ? 'left-6' : 'left-1'
                  }`}
                />
              </button>
            </div>

            {browserTabEnabled && (
            <div className="flex items-center justify-between gap-6 p-6">
              <div className="flex items-center gap-4 min-w-0">
                <div className={iconBoxClass}>
                  <Globe size={17} className="text-emerald-400" />
                </div>
                <div className="min-w-0">
                  <h4 className="text-xs font-black text-white uppercase tracking-tight">Open Site Links in Browser Tab</h4>
                  <p className="mt-0.5 text-[11px] font-medium leading-4 text-white/35">
                    Open Moctale, Letterboxd, Google Search, and download portals as tabs inside the Browser workspace
                    instead of launching a separate popup window.
                  </p>
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={openLinksInBrowserTab}
                aria-label="Open Site Links in Browser Tab"
                onClick={() => void handleOpenLinksInBrowserTabChange(!openLinksInBrowserTab)}
                className={`settings-switch relative h-6 w-11 flex-shrink-0 rounded-full border transition-all ${
                  openLinksInBrowserTab
                    ? 'border-emerald-500/50 bg-emerald-600 shadow-lg shadow-emerald-950/30'
                    : 'border-white/10 bg-white/5'
                }`}
              >
                <span
                  className={`absolute top-1 h-4 w-4 rounded-full bg-white shadow-lg transition-all ${
                    openLinksInBrowserTab ? 'left-6' : 'left-1'
                  }`}
                />
              </button>
            </div>
            )}

            {browserTabEnabled && (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-6">
              <div className="flex items-center gap-4 min-w-0">
                <div className={iconBoxClass}>
                  <LayoutGrid size={17} className="text-sky-400" />
                </div>
                <div className="min-w-0">
                  <h4 className="text-xs font-black text-white uppercase tracking-tight">Browser Home Screen Layout</h4>
                  <p className="mt-0.5 text-[11px] font-medium leading-4 text-white/35">
                    Choose between Linear Studio Minimal (default), Editorial Cinema Spotlight, or Frosted Glass Studio. You can also switch directly on the New Tab page.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.03] p-1 shrink-0">
                {([
                  { id: 'linear', label: 'Linear' },
                  { id: 'editorial', label: 'Editorial' },
                  { id: 'frosted', label: 'Frosted' }
                ] as const).map(opt => {
                  const active = browserHomeLayout === opt.id
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => void handleBrowserHomeLayoutChange(opt.id)}
                      className={`px-3 py-1.5 rounded-lg text-[11px] font-bold transition-all ${
                        active
                          ? 'bg-primary text-white shadow'
                          : 'text-white/50 hover:text-white hover:bg-white/[0.06]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  )
                })}
              </div>
            </div>
            )}

            {browserTabEnabled && (
            <div className="p-6 space-y-4">
              <div className="flex items-center gap-4">
                <div className={iconBoxClass}>
                  <ShieldCheck size={17} className="text-emerald-400" />
                </div>
                <div className="min-w-0">
                  <h4 className="text-xs font-black text-white uppercase tracking-tight">Browser AdBlocker Shields</h4>
                  <p className="mt-0.5 text-[11px] font-medium leading-4 text-white/35">
                    All 4 adblockers are active by default for YouTube, popups, trackers, and download mirrors. Toggle any module ON or OFF anytime.
                  </p>
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pl-0 sm:pl-14">
                {ADBLOCK_MODULES_META.map(mod => {
                  const enabled = adblockConfig[mod.key]
                  return (
                    <div
                      key={mod.key}
                      className="flex items-center justify-between gap-4 rounded-xl border border-white/10 bg-white/[0.03] p-4"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-bold text-white truncate">{mod.name}</span>
                          <span className="rounded bg-white/10 px-1.5 py-0.5 text-[9px] font-bold uppercase text-white/60 shrink-0">
                            {mod.badge}
                          </span>
                        </div>
                        <p className="mt-1 text-[11px] leading-4 text-white/40">{mod.description}</p>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={enabled}
                        aria-label={`Enable ${mod.name}`}
                        onClick={() => void handleToggleSettingsAdblock(mod.key)}
                        className={`settings-switch relative h-6 w-11 flex-shrink-0 rounded-full border transition-all ${
                          enabled
                            ? 'border-emerald-500/50 bg-emerald-600 shadow-lg shadow-emerald-950/30'
                            : 'border-white/10 bg-white/5'
                        }`}
                      >
                        <span
                          className={`absolute top-1 h-4 w-4 rounded-full bg-white shadow-lg transition-all ${
                            enabled ? 'left-6' : 'left-1'
                          }`}
                        />
                      </button>
                    </div>
                  )
                })}
              </div>
            </div>
            )}
            </>
            )}
          </div>
        </section>
        )}
        </>
        )}

        {showLibraryTab && (
        <>
        {showWatchedFolders && (
        <section>
          <div className="flex items-center justify-between mb-3">
            <h3 className={sectionTitleClass}>Watched Folders</h3>
            <button
              onClick={handleAddFolder}
              disabled={!!scanning}
              className={`${compactButtonClass} bg-red-600 text-white shadow-lg shadow-red-950/20 hover:bg-red-700`}
            >
              <Plus size={16} />
              <span>{scanning ? 'Scanning…' : 'Add Folder'}</span>
            </button>
          </div>
          {folderMessage && (
            <div className={`mb-3 flex items-center gap-2 text-[11px] font-bold ${folderMessage.isError ? 'text-red-400' : 'text-emerald-400'}`}>
              {folderMessage.isError ? <AlertTriangle size={14} /> : <Check size={14} />}
              <span>{folderMessage.text}</span>
            </div>
          )}

          <div className={`${panelClass} overflow-hidden`}>
            {folders.length === 0 ? (
              <div className="settings-empty-card flex flex-col items-center justify-center space-y-3 py-12 text-white/20">
                <FolderOpen size={36} strokeWidth={1} />
                <p className="text-xs font-bold uppercase tracking-[0.18em]">No folders added yet</p>
              </div>
            ) : (
              <div className="settings-divide divide-y divide-white/5">
                {folders.map((folder: any) => (
                  <div
                    key={folder.id}
                    className="group flex items-center justify-between gap-4 p-4 transition-all hover:bg-white/[0.02]"
                  >
                    <div className="flex items-center gap-4 min-w-0">
                      <div className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
                        <FolderOpen size={17} />
                      </div>
                      <div className="min-w-0">
                        <p className="max-w-2xl truncate text-xs font-black text-white" title={folder.path}>
                          {folder.path}
                        </p>
                        {scanning === folder.path && (
                          <p className="text-[10px] font-black text-primary uppercase tracking-widest animate-pulse mt-1">Currently Scanning…</p>
                        )}
                      </div>
                    </div>
                    <button
                      onClick={() => handleRemoveFolder(folder.path)}
                      className="rounded-xl bg-white/5 p-2 text-white/20 opacity-70 transition-all hover:bg-red-500/10 hover:text-red-500 group-hover:opacity-100"
                      title="Remove folder"
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
        )}

        {showDownloadsSection && (
        <section>
          <div className="flex items-center justify-between mb-3">
            <h3 className={sectionTitleClass}>Downloads</h3>
          </div>

          <div className={panelClass}>
            {showDownloadsDir && (
            <div className="p-6 space-y-5">
              <div className="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
                <div className="flex items-center gap-4 min-w-0">
                  <div className={iconBoxClass}>
                    <Download size={18} className="text-primary" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2.5">
                      <h4 className="text-xs font-black text-white uppercase tracking-tight">Downloads Directory</h4>
                      {downloadDirInfo && (
                        <span className={`inline-flex items-center rounded-md px-2 py-0.5 text-[9px] font-black uppercase tracking-wider ${
                          downloadDirInfo.isCustom
                            ? 'bg-amber-400/10 text-amber-300 border border-amber-400/20'
                            : 'bg-primary/10 text-primary border border-primary/20'
                        }`}>
                          {downloadDirInfo.isCustom ? 'Custom Location' : 'Default Location'}
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-[11px] font-medium leading-4 text-white/40 max-w-xl">
                      Unified download destination for all movies and episodes — whether downloaded via Magnets/Torrents or Direct Download websites (such as HDHub4u, KatmovieHD, Movies4u, etc.).
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2.5 flex-shrink-0">
                  <button
                    type="button"
                    onClick={handleChangeDownloadDir}
                    disabled={downloadDirBusy}
                    className={`${compactButtonClass} bg-red-600 text-white shadow-lg shadow-red-950/20 hover:bg-red-700`}
                    title="Browse and select a folder on your computer"
                  >
                    <FolderOpen size={15} />
                    <span>{downloadDirBusy ? 'Saving…' : 'Change Location'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleOpenDownloadDir}
                    className={`${compactButtonClass} border border-white/10 bg-white/5 text-white hover:bg-white/10`}
                    title="Open this folder in File Explorer"
                  >
                    <Maximize2 size={14} />
                    <span>Open Folder</span>
                  </button>
                  {downloadDirInfo?.isCustom && (
                    <button
                      type="button"
                      onClick={handleResetDownloadDir}
                      disabled={downloadDirBusy}
                      className={`${compactButtonClass} border border-white/10 bg-transparent text-white/50 hover:text-white hover:bg-white/5`}
                      title="Reset back to default Downloads/MyCinema"
                    >
                      <RotateCcw size={14} />
                      <span>Reset Default</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Folder path & drive storage display card */}
              <div className="settings-drive-card rounded-2xl border border-white/10 bg-black/30 p-4 space-y-3">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <HardDrive size={16} className="text-white/40 flex-shrink-0" />
                    <p className="truncate font-mono text-[11px] font-medium text-white/90 select-all" title={downloadDirInfo?.currentPath || 'Loading path…'}>
                      {downloadDirInfo?.currentPath || 'Checking download location…'}
                    </p>
                  </div>
                  {downloadDirStorage && downloadDirStorage.total > 0 && (
                    <div className="flex items-center gap-2 text-[11px] font-semibold text-white/50 flex-shrink-0">
                      <span className="text-white/80">{formatStorageBytes(downloadDirStorage.free)}</span> free of {formatStorageBytes(downloadDirStorage.total)}
                    </div>
                  )}
                </div>

                {downloadDirStorage && downloadDirStorage.total > 0 && (
                  <div className="space-y-1">
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                      <div
                        className={`h-full rounded-full transition-all duration-500 ${
                          downloadDirStorage.percentUsed >= 90 ? 'bg-red-400' :
                          downloadDirStorage.percentUsed >= 75 ? 'bg-amber-400' :
                          'bg-primary'
                        }`}
                        style={{ width: `${Math.min(100, Math.max(0, downloadDirStorage.percentUsed))}%` }}
                      />
                    </div>
                  </div>
                )}
              </div>

              {downloadDirMessage && (
                <div className={`flex items-center gap-2 text-[11px] font-bold ${
                  downloadDirMessage.isError ? 'text-red-400' : 'text-primary'
                }`}>
                  {downloadDirMessage.isError ? <AlertTriangle size={14} /> : <Check size={14} />}
                  <span>{downloadDirMessage.text}</span>
                </div>
              )}
            </div>
            )}
          </div>
        </section>
        )}

        {showDownloadSites && (
        <section>
          <h3 className={sectionTitleClass}>Download Sites</h3>
          <div className={`${panelClass} p-6 space-y-4`}>
            <p className="max-w-2xl text-xs font-medium leading-5 text-white/30">
              Detail screen cards auto-find the latest working link. If auto-find fails, paste the current site link here manually.
            </p>
            {downloadSiteMessage && (
              <p className={`text-[11px] font-bold ${downloadSiteMessage.isError ? 'text-red-400' : 'text-emerald-400'}`}>
                {downloadSiteMessage.text}
              </p>
            )}
            <div className="grid grid-cols-1 gap-3">
              {downloadSites.map(site => (
                <div key={site.id} className="settings-site-card flex flex-col gap-3 rounded-2xl border border-white/10 bg-black/20 p-4 md:flex-row md:items-center">
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <div
                      className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-xl text-[11px] font-black"
                      style={{ backgroundColor: `${site.accent}1a`, color: site.accent }}
                    >
                      {site.shortLabel}
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-black text-white">{site.name}</p>
                      <p className="truncate text-[11px] font-medium text-white/35" title={site.domain || site.portalUrl}>
                        {site.domain ? `${site.domain}${site.manual ? ' · manual' : site.stale ? ' · needs refresh' : ' · auto'}` : 'No link yet — opens on first use'}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-1 flex-col gap-2 sm:flex-row">
                    <input
                      type="text"
                      value={downloadSiteDrafts[site.id] ?? ''}
                      onChange={e => setDownloadSiteDrafts(prev => ({ ...prev, [site.id]: e.target.value }))}
                      onKeyDown={e => { if (e.key === 'Enter') void handleSaveDownloadSiteDomain(site.id) }}
                      placeholder="https://current-mirror.example"
                      disabled={downloadSiteBusyId === site.id}
                      className="settings-site-input h-9 min-w-0 flex-1 rounded-lg border border-white/10 bg-black/30 px-2.5 text-[12px] font-semibold text-white outline-none placeholder:text-white/25 focus:border-primary/50 disabled:opacity-60"
                    />
                    <button
                      type="button"
                      onClick={() => void handleSaveDownloadSiteDomain(site.id)}
                      disabled={!((downloadSiteDrafts[site.id] || '').trim()) || downloadSiteBusyId === site.id}
                      className={`settings-site-btn ${compactButtonClass} border border-white/10 bg-white/5 text-white hover:bg-white/10`}
                    >
                      <span>{downloadSiteBusyId === site.id ? 'Saving…' : 'Save'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleRefreshDownloadSiteDomain(site.id)}
                      disabled={downloadSiteBusyId === site.id}
                      className={`settings-site-btn ${compactButtonClass} border border-white/10 bg-transparent text-white/50 hover:text-white hover:bg-white/5`}
                      title="Re-check the live link right now"
                    >
                      <span>{downloadSiteBusyId === site.id ? 'Checking…' : 'Refresh'}</span>
                    </button>
                    {(site.domain || site.manual) && (
                      <button
                        type="button"
                        onClick={() => void handleResetDownloadSiteDomain(site.id)}
                        disabled={downloadSiteBusyId === site.id}
                        className={`settings-site-btn ${compactButtonClass} border border-white/10 bg-transparent text-white/50 hover:text-white hover:bg-white/5`}
                      >
                        <span>Auto</span>
                      </button>
                    )}
                  </div>
                </div>
              ))}
              {downloadSites.length === 0 && (
                <p className="text-[11px] font-bold text-white/30">Loading sites…</p>
              )}
            </div>
          </div>
        </section>
        )}
        </>
        )}

        {showBackupTab && (
        <>
        {showBackupRestore && (
        <section>
          <h3 className={sectionTitleClass}>Backup & Restore</h3>
          <div className={`${panelClass} flex flex-col justify-between gap-6 p-6 md:flex-row md:items-center`}>
            <div className="flex items-center gap-4 min-w-0">
              <div className={iconBoxClass}>
                <HardDrive size={17} />
              </div>
              <div className="min-w-0">
                <h4 className="text-xs font-black text-white uppercase tracking-tight">Library & Focus Tube Backup</h4>
                <p className="mt-0.5 text-[11px] font-medium leading-4 text-white/35">
                  Export or restore watched folders, watchlist, favorites, online resumes, followed series, and Focus Tube channels & categories.
                </p>
                {backupMessage && (
                  <p className="mt-1 text-[11px] font-bold leading-4 text-primary">
                    {backupMessage}
                  </p>
                )}
              </div>
            </div>
            <div className="flex flex-col gap-2 sm:flex-row flex-shrink-0">
              <button
                type="button"
                onClick={handleExportBackup}
                disabled={backupBusy}
                className={`${compactButtonClass} border border-white/10 bg-white/5 text-white hover:bg-white/10`}
              >
                <Upload size={16} />
                <span>{backupBusy ? 'Working...' : 'Export'}</span>
              </button>
              <button
                type="button"
                onClick={handleImportBackup}
                disabled={backupBusy}
                className={`${compactButtonClass} bg-red-600 text-white shadow-lg shadow-red-950/20 hover:bg-red-700`}
              >
                <Download size={16} />
                <span>{backupBusy ? 'Working...' : 'Import'}</span>
              </button>
            </div>
          </div>
        </section>
        )}

        {/* Danger Zone */}
        {showDangerZone && (
        <section className="border-t border-white/10 pt-8 mt-8">
          <div className="mb-4 flex items-center gap-3 ml-1">
            <AlertTriangle size={20} className="text-red-500 animate-pulse" />
            <h3 className="text-[12px] font-black text-red-500 uppercase tracking-[0.25em]">Danger Zone</h3>
          </div>
          
          <div className="settings-danger-card flex flex-col justify-between gap-6 rounded-3xl border border-red-500/20 bg-gradient-to-r from-red-500/10 to-transparent p-6 md:flex-row md:items-center">
            <div className="space-y-1">
              <h4 className="text-sm font-black uppercase text-white">Clear All Application Data</h4>
              <p className="max-w-2xl text-xs font-medium leading-5 text-white/30">
                This will completely reset MyCinema, deleting your local library, watch history, watchlist, and custom settings. This action is permanent and cannot be undone.
              </p>
            </div>
            <button
              onClick={handleClearAllData}
              className={`${compactButtonClass} flex-shrink-0 border border-red-500/20 bg-red-500/10 text-red-500 shadow-xl shadow-red-600/10 hover:bg-red-600 hover:text-white`}
            >
              Clear All Data
            </button>
          </div>
        </section>
        )}
        </>
        )}
        </div>

        {/* Right Side: User Profile Card */}
        <aside className="xl:sticky xl:top-6">
          <h3 className={sectionTitleClass}>User Profile</h3>
          <div className={`${panelClass} ${matchesProfileSearch ? 'ring-2 ring-primary/50' : ''} relative flex flex-col items-center overflow-hidden p-7 text-center space-y-6`}>
            {/* Subtle Ambient Spotlight Behind Avatar */}
            <div className="pointer-events-none relative flex items-center justify-center pt-1">
              <div className="absolute h-44 w-44 rounded-full bg-primary/20 blur-2xl opacity-70" />
              {/* Large Current Profile Picture */}
              <button
                type="button"
                onClick={() => setIsProfileModalOpen(true)}
                title="Change Profile Picture"
                className={`pointer-events-auto group relative isolate flex h-48 w-48 cursor-pointer items-center justify-center overflow-hidden rounded-[2rem] transform-gpu [clip-path:inset(0_round_2rem)] ${
                  profileImage && !profileImageFailed ? 'bg-transparent ring-2 ring-line/15' : 'bg-gradient-to-br from-red-500 to-red-700'
                } text-6xl font-black text-white shadow-2xl shadow-black/30 transition-all duration-300 hover:scale-[1.03] hover:ring-primary/50`}
              >
                {profileImage && !profileImageFailed ? (
                  <img
                    src={resolveProfileImageUrl(profileImage) ?? undefined}
                    alt={userName}
                    className="h-full w-full object-cover transform-gpu transition-transform duration-500 group-hover:scale-105"
                    onError={() => setProfileImageFailed(true)}
                  />
                ) : (
                  userName.charAt(0).toUpperCase()
                )}
                <div
                  className="keep-dark absolute inset-0 flex flex-col items-center justify-center gap-1.5 opacity-0 transition-opacity duration-200 group-hover:opacity-100"
                  style={{ backgroundColor: 'rgba(0, 0, 0, 0.58)', color: '#ffffff' }}
                >
                  <ImageIcon size={24} className="text-white" style={{ color: '#ffffff' }} />
                  <span className="text-[11px] font-bold uppercase tracking-wider text-white" style={{ color: '#ffffff' }}>
                    Change Photo
                  </span>
                </div>
              </button>
            </div>

            {/* Display Name */}
            <div className="w-full space-y-2 border-t border-line/10 pt-5">
              <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-muted">Display Name</p>
              {isEditingName ? (
                <div className="flex flex-col items-center gap-2.5">
                  <input
                    type="text"
                    autoFocus
                    value={tempName}
                    onChange={(e) => setTempName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void handleSaveName()
                      if (e.key === 'Escape') {
                        setIsEditingName(false)
                        setTempName(userName)
                      }
                    }}
                    className="w-full rounded-xl border border-primary/40 bg-surface px-3 py-2 text-center text-sm font-bold text-text transition-all focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                  />
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleSaveName}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500/20 px-3.5 py-1.5 text-[11px] font-bold text-emerald-500 transition-all hover:bg-emerald-500 hover:text-white"
                    >
                      <Check size={14} />
                      Save
                    </button>
                    <button
                      type="button"
                      onClick={() => { setIsEditingName(false); setTempName(userName); }}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-line/10 px-3.5 py-1.5 text-[11px] font-bold text-muted transition-all hover:bg-line/15 hover:text-text"
                    >
                      <CloseIcon size={14} />
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex items-center justify-center gap-2">
                  <h4 className="max-w-[220px] truncate text-xl font-bold tracking-tight text-text">{userName}</h4>
                  <button
                    type="button"
                    onClick={() => {
                      setTempName(userName)
                      setIsEditingName(true)
                    }}
                    title="Edit Display Name"
                    aria-label="Edit Display Name"
                    className="rounded-lg p-1.5 text-muted transition-colors hover:bg-line/10 hover:text-primary"
                  >
                    <Pencil size={14} />
                  </button>
                </div>
              )}
              {profileMessage && (
                <p className="pt-1 text-[11px] font-bold text-red-400">{profileMessage}</p>
              )}
            </div>

            {/* Profile Picture Actions */}
            <div className="flex w-full items-center gap-2">
              <button
                type="button"
                onClick={() => setIsProfileModalOpen(true)}
                className="flex flex-1 items-center justify-center gap-2 rounded-xl border border-primary/30 bg-primary/10 px-4 py-2.5 text-[11px] font-bold uppercase tracking-wider text-primary transition-all hover:bg-primary hover:text-white"
              >
                <ImageIcon size={15} />
                <span>{profileImage ? 'Change Photo' : 'Add Photo'}</span>
              </button>
              {profileImage && (
                <button
                  type="button"
                  onClick={() => void handleProfileImageChange(null)}
                  title="Remove profile picture"
                  aria-label="Remove profile picture"
                  className="flex items-center justify-center rounded-xl border border-line/15 bg-surface/80 p-2.5 text-muted transition-all hover:border-red-500/35 hover:bg-red-500/10 hover:text-red-400"
                >
                  <Trash2 size={15} />
                </button>
              )}
            </div>
          </div>
        </aside>
      </div>
      
      <ProfilePictureModal
        isOpen={isProfileModalOpen}
        onClose={() => setIsProfileModalOpen(false)}
        currentImage={profileImage}
        onSelectImage={handleProfileImageChange}
      />
    </div>
  )
}

export default React.memo(Settings)
