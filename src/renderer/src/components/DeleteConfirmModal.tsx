import React from 'react'
import { createPortal } from 'react-dom'
import { AlertTriangle, FolderOpen, ListMinus, Loader2, RotateCcw, Trash, Trash2, X } from 'lucide-react'

export type DeleteActionMode = 'trash' | 'permanent' | 'metadata-only'

export interface DeleteErrorState {
  message: string
  failedPath?: string
  lastMode: DeleteActionMode
}

interface DeleteConfirmModalProps {
  open: boolean
  title: string
  subtitle?: string
  sizeLabel?: string
  isLight?: boolean
  isDeleting?: boolean
  error?: DeleteErrorState | null
  allowMetadataOnly?: boolean
  onConfirm: (mode: DeleteActionMode) => void
  onRetry?: () => void
  onOpenFolder?: () => void
  onClose: () => void
}

export const DeleteConfirmModal: React.FC<DeleteConfirmModalProps> = ({
  open,
  title,
  subtitle,
  sizeLabel,
  isLight = false,
  isDeleting = false,
  error = null,
  allowMetadataOnly = true,
  onConfirm,
  onRetry,
  onOpenFolder,
  onClose
}) => {
  if (!open) return null

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      data-fullscreen-gesture-ignore="true"
      onClick={() => {
        if (!isDeleting) onClose()
      }}
      className="fixed inset-0 z-[1000] flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm animate-in fade-in duration-150"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className={`w-full max-w-sm rounded-2xl p-5 shadow-[0_24px_64px_rgba(0,0,0,0.75)] border transition-all ${
          isLight
            ? 'bg-white border-slate-200 text-slate-900'
            : 'bg-[#111622]/95 border-white/10 text-white backdrop-blur-xl'
        }`}
      >
        {isDeleting ? (
          <div className="py-6 flex flex-col items-center text-center gap-3">
            <Loader2 size={24} className="animate-spin text-white/70" />
            <div className="space-y-1">
              <p className="text-sm font-semibold">Deleting...</p>
              <p className={`text-xs ${isLight ? 'text-slate-500' : 'text-white/45'}`}>
                Releasing file handles and updating library
              </p>
            </div>
          </div>
        ) : error ? (
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-xl bg-amber-500/15 text-amber-400 border border-amber-500/25 flex items-center justify-center shrink-0">
                  <AlertTriangle size={18} />
                </div>
                <div>
                  <h3 className="text-sm font-bold">Couldn&apos;t Delete File</h3>
                  <p className={`text-xs ${isLight ? 'text-slate-500' : 'text-white/50'}`}>
                    Library entry was kept in sync
                  </p>
                </div>
              </div>
              <button
                onClick={onClose}
                className={`p-1 rounded-lg transition-colors ${
                  isLight ? 'text-slate-400 hover:text-slate-700 hover:bg-slate-100' : 'text-white/40 hover:text-white hover:bg-white/5'
                }`}
                aria-label="Close"
              >
                <X size={16} />
              </button>
            </div>

            <p className={`text-xs leading-relaxed ${isLight ? 'text-slate-600' : 'text-white/70'}`}>
              {error.message}
            </p>

            {error.failedPath && (
              <p
                title={error.failedPath}
                className={`text-[11px] font-mono truncate px-2.5 py-1.5 rounded-lg border ${
                  isLight
                    ? 'bg-slate-50 border-slate-200 text-slate-500'
                    : 'bg-white/[0.03] border-white/10 text-white/45'
                }`}
              >
                {error.failedPath}
              </p>
            )}

            <div className="flex flex-col gap-2 pt-1">
              <div className="flex items-center gap-2">
                {onRetry && (
                  <button
                    onClick={onRetry}
                    className={`flex-1 flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold border transition-colors ${
                      isLight
                        ? 'bg-slate-900 border-slate-900 text-white hover:bg-slate-800'
                        : 'bg-white/[0.08] border-white/15 text-white hover:bg-white/[0.14]'
                    }`}
                  >
                    <RotateCcw size={13} />
                    Retry
                  </button>
                )}
                {onOpenFolder && (
                  <button
                    onClick={onOpenFolder}
                    className={`flex-1 flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold border transition-colors ${
                      isLight
                        ? 'border-slate-200 text-slate-700 hover:bg-slate-50'
                        : 'border-white/10 text-white/80 hover:bg-white/5'
                    }`}
                  >
                    <FolderOpen size={13} />
                    Open Folder
                  </button>
                )}
              </div>

              {allowMetadataOnly && (
                <button
                  onClick={() => onConfirm('metadata-only')}
                  className={`w-full px-3.5 py-2 rounded-xl text-xs font-medium transition-colors ${
                    isLight
                      ? 'text-slate-500 hover:text-slate-800 hover:bg-slate-100'
                      : 'text-white/50 hover:text-white hover:bg-white/5'
                  }`}
                >
                  Remove from App Only (Keep File)
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-1 min-w-0">
                <h3 className="text-sm font-bold">{title}</h3>
                {subtitle && (
                  <p className={`text-xs truncate ${isLight ? 'text-slate-500' : 'text-white/55'}`} title={subtitle}>
                    {subtitle}
                    {sizeLabel ? ` · ${sizeLabel}` : ''}
                  </p>
                )}
              </div>
              <button
                onClick={onClose}
                className={`p-1 rounded-lg transition-colors shrink-0 ${
                  isLight ? 'text-slate-400 hover:text-slate-700 hover:bg-slate-100' : 'text-white/40 hover:text-white hover:bg-white/5'
                }`}
                aria-label="Close"
              >
                <X size={16} />
              </button>
            </div>

            <div className="flex flex-col gap-2">
              <button
                onClick={() => onConfirm('trash')}
                className={`w-full flex items-center justify-between px-3.5 py-2.5 rounded-xl text-xs font-semibold border transition-colors ${
                  isLight
                    ? 'bg-slate-900 border-slate-900 text-white hover:bg-slate-800'
                    : 'bg-white/[0.07] border-white/12 text-white hover:bg-white/[0.12] hover:border-white/20'
                }`}
              >
                <span className="flex items-center gap-2">
                  <Trash size={13} className={isLight ? 'text-white/80' : 'text-white/70'} />
                  Move to Recycle Bin
                </span>
                <span className={`text-[10px] font-medium ${isLight ? 'text-white/70' : 'text-white/40'}`}>
                  Recoverable
                </span>
              </button>

              <button
                onClick={() => onConfirm('permanent')}
                className={`w-full flex items-center justify-between px-3.5 py-2.5 rounded-xl text-xs font-semibold border transition-colors ${
                  isLight
                    ? 'border-red-200 bg-red-50 text-red-600 hover:bg-red-100'
                    : 'border-red-500/20 bg-red-500/[0.08] text-red-400 hover:bg-red-500/[0.15] hover:border-red-500/35'
                }`}
              >
                <span className="flex items-center gap-2">
                  <Trash2 size={13} />
                  Delete Permanently
                </span>
                {sizeLabel && (
                  <span className="text-[10px] font-medium opacity-70">
                    Free {sizeLabel}
                  </span>
                )}
              </button>

              {allowMetadataOnly && (
                <button
                  onClick={() => onConfirm('metadata-only')}
                  className={`w-full flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-medium transition-colors ${
                    isLight
                      ? 'text-slate-500 hover:text-slate-800 hover:bg-slate-100'
                      : 'text-white/50 hover:text-white/85 hover:bg-white/[0.05]'
                  }`}
                >
                  <ListMinus size={13} className="opacity-75" />
                  Remove from App Only
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body
  )
}
