import React, { useState, useEffect, useRef, useCallback } from 'react'
import { createPortal } from 'react-dom'
import { motion, AnimatePresence } from 'framer-motion'
import {
  Bug,
  X,
  Paperclip,
  FileText,
  Film,
  Send,
  Check,
  AlertCircle,
  Loader2,
  Sparkles,
  ExternalLink
} from 'lucide-react'

const MAX_FILES = 5
const MAX_TOTAL_BYTES = 8 * 1024 * 1024
const MIN_DESCRIPTION_LENGTH = 10
const MAX_DESCRIPTION_LENGTH = 5000

const TOPIC_OPTIONS = [
  { label: 'Playback', value: 'Video Player / Playback' },
  { label: 'Downloads', value: 'Downloads / Torrents' },
  { label: 'FocusTube', value: 'FocusTube' },
  { label: 'Subtitles', value: 'Subtitles & Audio' },
  { label: 'UI', value: 'UI / Themes' },
  { label: 'Updates', value: 'Updates & Installer' },
  { label: 'Other', value: 'Other' }
] as const

const ALLOWED_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.bmp',
  '.mp4',
  '.webm',
  '.mov',
  '.mkv',
  '.txt',
  '.log',
  '.json',
  '.csv',
  '.md',
  '.pdf',
  '.doc',
  '.docx',
  '.zip'
])

const ACCEPT_ATTR = Array.from(ALLOWED_EXTENSIONS).join(',')

interface AttachedFileItem {
  id: string
  file: File
  previewUrl?: string
}

interface ReportBugModalProps {
  isOpen: boolean
  onClose: () => void
  currentVersion?: string
}

function getFileExtension(filename: string): string {
  const idx = filename.lastIndexOf('.')
  return idx >= 0 ? filename.slice(idx).toLowerCase() : ''
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export const ReportBugModal: React.FC<ReportBugModalProps> = ({
  isOpen,
  onClose,
  currentVersion
}) => {
  const [appVersion, setAppVersion] = useState(currentVersion || '')
  const [category, setCategory] = useState<string>(TOPIC_OPTIONS[0].value)
  const [description, setDescription] = useState('')
  const [contactEmail, setContactEmail] = useState('')
  const [includeDiagnostics, setIncludeDiagnostics] = useState(true)
  const [attachments, setAttachments] = useState<AttachedFileItem[]>([])
  const [isDragging, setIsDragging] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [serverError, setServerError] = useState(false)
  const [submitted, setSubmitted] = useState(false)

  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const attachmentsRef = useRef<AttachedFileItem[]>([])
  attachmentsRef.current = attachments

  const revokePreviews = useCallback((items: AttachedFileItem[]) => {
    items.forEach((item) => {
      if (item.previewUrl) URL.revokeObjectURL(item.previewUrl)
    })
  }, [])

  useEffect(() => {
    if (!isOpen) return
    setError(null)
    if (window.api?.getAppVersion) {
      window.api.getAppVersion().then((v) => {
        if (v) setAppVersion(v)
      }).catch(() => {})
    }
  }, [isOpen])

  useEffect(() => {
    return () => {
      revokePreviews(attachmentsRef.current)
    }
  }, [revokePreviews])

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isOpen && !submitting) {
        onClose()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isOpen, submitting, onClose])

  const addFiles = useCallback((incoming: FileList | File[]) => {
    const fileArray = Array.from(incoming || [])
    if (fileArray.length === 0) return

    setError(null)
    setAttachments((prev) => {
      const next = [...prev]
      let currentTotalBytes = next.reduce((acc, item) => acc + item.file.size, 0)
      const errors: string[] = []

      for (const file of fileArray) {
        if (next.length >= MAX_FILES) {
          errors.push(`Up to ${MAX_FILES} files allowed.`)
          break
        }

        const ext = getFileExtension(file.name)
        if (!ext || !ALLOWED_EXTENSIONS.has(ext)) {
          errors.push(`Unsupported file "${file.name}".`)
          continue
        }

        if (file.size <= 0) {
          errors.push(`"${file.name}" is empty.`)
          continue
        }

        if (currentTotalBytes + file.size > MAX_TOTAL_BYTES) {
          errors.push(`8 MB total attachment limit reached.`)
          continue
        }

        const duplicate = next.some(
          (item) => item.file.name === file.name && item.file.size === file.size
        )
        if (duplicate) continue

        const previewUrl = file.type.startsWith('image/') ? URL.createObjectURL(file) : undefined
        next.push({
          id: `${file.name}-${file.size}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          file,
          previewUrl
        })
        currentTotalBytes += file.size
      }

      if (errors.length > 0) {
        setError(errors[0])
      }
      return next
    })
  }, [])

  const removeAttachment = (id: string) => {
    setAttachments((prev) => {
      const target = prev.find((item) => item.id === id)
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl)
      return prev.filter((item) => item.id !== id)
    })
    setError(null)
  }

  const resetForm = () => {
    revokePreviews(attachments)
    setAttachments([])
    setDescription('')
    setError(null)
    setServerError(false)
    setSubmitted(false)
  }

  const handleClose = () => {
    if (submitting) return
    if (submitted) resetForm()
    onClose()
  }

  const handlePaste = (e: React.ClipboardEvent) => {
    const items = e.clipboardData?.items
    if (!items) return
    const pastedFiles: File[] = []
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i]
      if (item.kind === 'file') {
        const blobFile = item.getAsFile()
        if (blobFile) {
          const ext = getFileExtension(blobFile.name)
          if (!ext && blobFile.type.startsWith('image/')) {
            const imgExt = blobFile.type.split('/')[1] || 'png'
            pastedFiles.push(
              new File([blobFile], `screenshot-${Date.now()}.${imgExt}`, {
                type: blobFile.type
              })
            )
          } else {
            pastedFiles.push(blobFile)
          }
        }
      }
    }
    if (pastedFiles.length > 0) {
      e.preventDefault()
      addFiles(pastedFiles)
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (submitting) return

    const trimmedDescription = description.trim()
    const trimmedEmail = contactEmail.trim().toLowerCase()

    if (trimmedDescription.length < MIN_DESCRIPTION_LENGTH) {
      setError(`Please write at least ${MIN_DESCRIPTION_LENGTH} characters.`)
      return
    }

    if (trimmedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmedEmail)) {
      setError('Please enter a valid email address.')
      return
    }

    setSubmitting(true)
    setError(null)
    setServerError(false)

    try {
      const serializedAttachments = await Promise.all(
        attachments.map(async (item) => {
          const buffer = await item.file.arrayBuffer()
          return {
            name: item.file.name,
            type: item.file.type || 'application/octet-stream',
            size: item.file.size,
            bytes: new Uint8Array(buffer)
          }
        })
      )

      const res = await window.api.submitBugReport({
        category,
        description: trimmedDescription,
        contactEmail: trimmedEmail || undefined,
        includeDiagnostics,
        attachments: serializedAttachments
      })

      if (res?.error) {
        setError(res.error)
        setServerError(true)
        setSubmitting(false)
        return
      }

      revokePreviews(attachments)
      setAttachments([])
      setSubmitted(true)
    } catch (err: any) {
      setError(err?.message || 'Could not send report. Check your connection.')
      setServerError(true)
    } finally {
      setSubmitting(false)
    }
  }

  if (!isOpen) return null

  const displayVersion = appVersion || currentVersion || ''
  const versionLabel = displayVersion
    ? displayVersion.startsWith('v')
      ? displayVersion
      : `v${displayVersion}`
    : ''
  const totalBytes = attachments.reduce((sum, item) => sum + item.file.size, 0)
  const canSubmit = description.trim().length >= MIN_DESCRIPTION_LENGTH && !submitting

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="report-bug-title"
      className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/75 p-4 backdrop-blur-md"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) handleClose()
      }}
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.96, y: 8 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
        onPaste={handlePaste}
        onDragOver={(e) => {
          e.preventDefault()
          if (!submitting && !submitted) setIsDragging(true)
        }}
        onDragLeave={(e) => {
          if (e.currentTarget.contains(e.relatedTarget as Node)) return
          setIsDragging(false)
        }}
        onDrop={(e) => {
          e.preventDefault()
          setIsDragging(false)
          if (!submitting && !submitted && e.dataTransfer?.files?.length) {
            addFiles(e.dataTransfer.files)
          }
        }}
        className="report-bug-modal relative w-full max-w-[460px] overflow-hidden rounded-2xl border border-white/10 bg-[#0d1017] shadow-[0_28px_80px_rgba(0,0,0,0.65)]"
      >
        {/* Full-modal drag overlay */}
        <AnimatePresence>
          {isDragging && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-primary bg-[#0d1017]/90 backdrop-blur-sm"
            >
              <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-primary/15 text-primary">
                <Paperclip size={20} />
              </div>
              <p className="text-sm font-semibold text-white">Drop files to attach</p>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Minimal Header */}
        <div className="flex items-center justify-between px-6 pt-5 pb-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-primary/12 text-primary">
              <Bug size={16} />
            </div>
            <h3 id="report-bug-title" className="text-[15px] font-bold tracking-tight text-white">
              Report an Issue
            </h3>
            {versionLabel && (
              <span className="report-bug-version rounded-full bg-white/[0.06] px-2 py-0.5 text-[10px] font-semibold text-white/45">
                {versionLabel}
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={handleClose}
            disabled={submitting}
            aria-label="Close"
            className="report-bug-close rounded-lg p-1.5 text-white/35 transition-colors hover:bg-white/[0.08] hover:text-white disabled:opacity-40"
          >
            <X size={16} />
          </button>
        </div>

        <AnimatePresence mode="wait">
          {submitted ? (
            <motion.div
              key="success"
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.2 }}
              className="px-6 pb-6 pt-4 text-center space-y-5"
            >
              <motion.div
                initial={{ scale: 0.5, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                transition={{ type: 'spring', stiffness: 320, damping: 20 }}
                className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-400 ring-1 ring-emerald-500/30"
              >
                <Check size={26} strokeWidth={2.6} />
              </motion.div>

              <div className="space-y-1.5">
                <h4 className="text-base font-bold text-white">Thanks, we got it!</h4>
                <p className="text-xs leading-relaxed text-white/55 max-w-xs mx-auto">
                  Your report is on its way to our inbox. We&apos;ll look into it and fix it soon.
                </p>
              </div>

              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={resetForm}
                  className="report-bug-secondary-btn flex-1 rounded-xl border border-white/10 bg-white/[0.04] py-2.5 text-xs font-semibold text-white/75 transition-colors hover:bg-white/[0.08] hover:text-white"
                >
                  Send another
                </button>
                <button
                  type="button"
                  onClick={handleClose}
                  className="flex-1 rounded-xl bg-primary py-2.5 text-xs font-bold text-white shadow-lg shadow-primary/25 transition-all hover:bg-primary/90 active:scale-[0.98]"
                >
                  Done
                </button>
              </div>
            </motion.div>
          ) : (
            <motion.form
              key="form"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onSubmit={handleSubmit}
              className="px-6 pb-6 pt-2 space-y-4"
            >
              {/* Topic Pills */}
              <div className="flex flex-wrap gap-1.5">
                {TOPIC_OPTIONS.map((topic) => {
                  const active = category === topic.value
                  return (
                    <button
                      key={topic.value}
                      type="button"
                      disabled={submitting}
                      onClick={() => setCategory(topic.value)}
                      className={`report-bug-pill rounded-full px-3 py-1 text-[11px] font-semibold transition-all ${
                        active
                          ? 'is-active bg-primary text-white shadow-sm shadow-primary/30'
                          : 'bg-white/[0.05] text-white/55 hover:bg-white/[0.1] hover:text-white'
                      }`}
                    >
                      {topic.label}
                    </button>
                  )
                })}
              </div>

              {/* Main Textarea */}
              <div>
                <textarea
                  id="bug-description"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  rows={4}
                  maxLength={MAX_DESCRIPTION_LENGTH}
                  autoFocus
                  required
                  disabled={submitting}
                  placeholder="What's not working? Tell us briefly what happened..."
                  className="w-full rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-3 text-[13px] leading-relaxed text-white placeholder-white/30 outline-none transition-all focus:border-primary/60 focus:bg-white/[0.05] disabled:opacity-50 resize-none"
                />
              </div>

              {/* Minimal Attachment Trigger + Friendly Advice */}
              <div className="space-y-2.5">
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept={ACCEPT_ATTR}
                  disabled={submitting}
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files?.length) addFiles(e.target.files)
                    e.target.value = ''
                  }}
                />

                <div className="report-bug-attach-bar flex items-center justify-between gap-3 rounded-xl border border-dashed border-white/12 bg-white/[0.02] px-3.5 py-2.5 transition-colors hover:border-white/25">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={submitting}
                    className="inline-flex items-center gap-2 text-xs font-semibold text-white/85 hover:text-white transition-colors"
                  >
                    <Paperclip size={14} className="text-primary shrink-0" />
                    <span>Attach files or screenshots</span>
                  </button>
                  <span className="report-bug-hint text-[11px] text-white/40 truncate">
                    {attachments.length > 0
                      ? `${attachments.length}/${MAX_FILES} · ${formatBytes(totalBytes)}`
                      : 'Helps us fix it faster'}
                  </span>
                </div>

                {/* Attached File Chips */}
                <AnimatePresence initial={false}>
                  {attachments.length > 0 && (
                    <motion.div
                      initial={{ opacity: 0, height: 0 }}
                      animate={{ opacity: 1, height: 'auto' }}
                      exit={{ opacity: 0, height: 0 }}
                      className="flex flex-wrap gap-2"
                    >
                      {attachments.map((item) => {
                        const ext = getFileExtension(item.file.name)
                        const isVideo =
                          item.file.type.startsWith('video/') ||
                          ['.mp4', '.webm', '.mov', '.mkv'].includes(ext)

                        return (
                          <motion.div
                            key={item.id}
                            layout
                            initial={{ opacity: 0, scale: 0.9 }}
                            animate={{ opacity: 1, scale: 1 }}
                            exit={{ opacity: 0, scale: 0.9 }}
                            className="report-bug-file-chip group flex items-center gap-2 rounded-lg border border-white/10 bg-white/[0.04] pl-1.5 pr-2 py-1 max-w-[200px]"
                          >
                            {item.previewUrl ? (
                              <img
                                src={item.previewUrl}
                                alt={item.file.name}
                                className="h-5 w-5 rounded object-cover shrink-0"
                              />
                            ) : isVideo ? (
                              <Film size={13} className="text-violet-400 shrink-0 ml-0.5" />
                            ) : (
                              <FileText size={13} className="text-amber-400 shrink-0 ml-0.5" />
                            )}
                            <span className="text-[11px] font-medium text-white/80 truncate">
                              {item.file.name}
                            </span>
                            <button
                              type="button"
                              onClick={() => removeAttachment(item.id)}
                              disabled={submitting}
                              aria-label={`Remove ${item.file.name}`}
                              className="text-white/35 hover:text-red-400 transition-colors shrink-0"
                            >
                              <X size={12} />
                            </button>
                          </motion.div>
                        )
                      })}
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>

              {/* Optional Email */}
              <input
                id="bug-email"
                type="email"
                value={contactEmail}
                onChange={(e) => setContactEmail(e.target.value)}
                placeholder="Your email (optional, if you'd like a reply)"
                disabled={submitting}
                className="w-full rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-2.5 text-xs text-white placeholder-white/30 outline-none transition-all focus:border-primary/60 focus:bg-white/[0.05] disabled:opacity-50"
              />

              {/* Error Banner */}
              <AnimatePresence>
                {error && (
                  <motion.div
                    role="alert"
                    initial={{ opacity: 0, y: -4 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0 }}
                    className="overflow-hidden rounded-xl border border-red-400/25 bg-red-500/10 px-3.5 py-2.5 text-xs font-medium text-red-200 space-y-2"
                  >
                    <div className="flex items-start gap-2 min-w-0">
                      <AlertCircle size={14} className="mt-0.5 shrink-0" />
                      <span className="min-w-0 flex-1 break-words leading-relaxed">{error}</span>
                    </div>
                    {serverError && window.api?.openBugReportEmailDraft && (
                      <div className="pl-5">
                        <button
                          type="button"
                          onClick={() =>
                            window.api.openBugReportEmailDraft?.({
                              category,
                              description: description.trim()
                            })
                          }
                          className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-red-100 underline underline-offset-2 hover:text-white transition-colors"
                        >
                          <ExternalLink size={11} />
                          <span>Send via your email app instead</span>
                        </button>
                      </div>
                    )}
                  </motion.div>
                )}
              </AnimatePresence>

              {/* Footer: Minimal diagnostics toggle + Send button */}
              <div className="flex items-center justify-between gap-3 pt-1">
                <label
                  className="report-bug-diag-toggle inline-flex items-center gap-2 text-[11px] text-white/45 cursor-pointer select-none hover:text-white/70 transition-colors"
                  title="Includes app version, OS, and hardware specs — never personal files or watch history"
                >
                  <input
                    type="checkbox"
                    checked={includeDiagnostics}
                    onChange={(e) => setIncludeDiagnostics(e.target.checked)}
                    disabled={submitting}
                    className="h-3.5 w-3.5 rounded border-white/20 accent-primary cursor-pointer"
                  />
                  <span className="inline-flex items-center gap-1">
                    <Sparkles size={11} className="text-primary/80" />
                    Include app info
                  </span>
                </label>

                <button
                  type="submit"
                  disabled={!canSubmit}
                  className="inline-flex items-center justify-center gap-2 rounded-xl bg-primary px-5 py-2.5 text-xs font-bold text-white shadow-lg shadow-primary/25 transition-all hover:bg-primary/90 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40 disabled:shadow-none"
                >
                  {submitting ? (
                    <>
                      <Loader2 size={14} className="animate-spin" />
                      <span>Sending…</span>
                    </>
                  ) : (
                    <>
                      <Send size={13} />
                      <span>Send Report</span>
                    </>
                  )}
                </button>
              </div>
            </motion.form>
          )}
        </AnimatePresence>
      </motion.div>
    </div>,
    document.body
  )
}
