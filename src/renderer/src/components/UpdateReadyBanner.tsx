import React from 'react'
import { Download, Loader2, Sparkles, X } from 'lucide-react'

interface UpdateReadyBannerProps {
  visible: boolean
  isLight: boolean
  version?: string
  releaseSummary?: string
  isRestarting?: boolean
  onRestart: () => void
  onWhatsNew: () => void
  onDismiss: () => void
}

export const UpdateReadyBanner: React.FC<UpdateReadyBannerProps> = ({
  visible,
  isLight,
  version,
  releaseSummary,
  isRestarting = false,
  onRestart,
  onWhatsNew,
  onDismiss
}) => {
  if (!visible) return null

  const title = version ? `Update Ready · v${version}` : 'Update Ready'
  const description =
    releaseSummary?.trim() || 'New update downloaded and ready to install.'

  return (
    <div
      role="status"
      aria-live="polite"
      className={`fixed bottom-6 right-6 z-[95] w-[348px] max-w-[calc(100vw-2rem)] rounded-2xl border p-4 backdrop-blur-2xl transition-all duration-300 ${
        isLight
          ? 'border-slate-200/90 bg-white/85 text-slate-900 shadow-[0_20px_50px_rgba(15,23,42,0.16)]'
          : 'border-white/15 bg-[#12151f]/88 text-white shadow-[0_24px_60px_rgba(0,0,0,0.58)]'
      }`}
    >
      <div className="flex items-start gap-3">
        <div
          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border ${
            isLight
              ? 'border-primary/20 bg-primary/10 text-primary'
              : 'border-primary/30 bg-primary/15 text-primary shadow-[0_0_20px_rgba(229,9,20,0.22)]'
          }`}
        >
          {isRestarting ? (
            <Loader2 size={16} className="animate-spin" />
          ) : (
            <Download size={16} />
          )}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <p className="truncate text-[13px] font-bold tracking-tight">
              {title}
            </p>
            <button
              type="button"
              onClick={onDismiss}
              aria-label="Dismiss update banner"
              title="Dismiss (stays in sidebar)"
              className={`-mr-1 -mt-0.5 rounded-lg p-1 transition-colors ${
                isLight
                  ? 'text-slate-400 hover:bg-slate-100 hover:text-slate-700'
                  : 'text-white/40 hover:bg-white/10 hover:text-white'
              }`}
            >
              <X size={13} />
            </button>
          </div>
          <p
            className={`mt-1 line-clamp-2 text-[11.5px] leading-relaxed ${
              isLight ? 'text-slate-600' : 'text-white/60'
            }`}
          >
            {description}
          </p>
        </div>
      </div>

      <div className="mt-3.5 flex items-center gap-2">
        <button
          type="button"
          onClick={onRestart}
          disabled={isRestarting}
          className="flex-1 rounded-xl bg-primary px-3 py-2 text-[11.5px] font-bold text-white shadow-[0_6px_20px_rgba(229,9,20,0.32)] transition-all hover:brightness-110 active:scale-[0.98] disabled:cursor-wait disabled:opacity-65"
        >
          {isRestarting ? 'Restarting...' : 'Restart & Update'}
        </button>
        <button
          type="button"
          onClick={onWhatsNew}
          className={`inline-flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-[11.5px] font-semibold transition-colors ${
            isLight
              ? 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
              : 'border-white/12 bg-white/[0.06] text-white/80 hover:bg-white/[0.12] hover:text-white'
          }`}
        >
          <Sparkles size={12} />
          <span>What&apos;s New</span>
        </button>
      </div>
    </div>
  )
}

export default UpdateReadyBanner
