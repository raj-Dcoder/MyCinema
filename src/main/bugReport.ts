import os from 'os'
import path from 'path'

export const BUG_REPORT_MAX_FILES = 5
export const BUG_REPORT_MAX_TOTAL_BYTES = 8 * 1024 * 1024 // 8 MB combined limit
export const BUG_REPORT_MIN_DESCRIPTION_LENGTH = 10
export const BUG_REPORT_MAX_DESCRIPTION_LENGTH = 5000
export const BUG_REPORT_MAX_TITLE_LENGTH = 140
export const BUG_REPORT_COOLDOWN_MS = 60_000

export const BUG_REPORT_CATEGORIES = [
  'Video Player / Playback',
  'Downloads / Torrents',
  'FocusTube',
  'Subtitles & Audio',
  'UI / Themes',
  'Updates & Installer',
  'Other'
] as const

export const BUG_REPORT_ALLOWED_EXTENSIONS = new Set([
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

export interface BugReportAttachmentInput {
  name: string
  type?: string
  size?: number
  bytes: Uint8Array | ArrayBuffer | number[]
}

export interface BugReportPayload {
  category: string
  title?: string
  description: string
  contactEmail?: string
  includeDiagnostics?: boolean
  attachments?: BugReportAttachmentInput[]
}

export interface NormalizedAttachment {
  name: string
  type: string
  bytes: Uint8Array
}

export interface ValidatedBugReport {
  category: string
  title: string
  description: string
  contactEmail: string
  includeDiagnostics: boolean
  attachments: NormalizedAttachment[]
}

export interface BugReportResult {
  ok?: boolean
  message?: string
  error?: string
}

export interface SubmitBugReportOptions {
  recipientEmail: string
  appVersion: string
  endpointUrl?: string
  fetchFn?: typeof fetch
  now?: number
  lastSubmittedAt?: number
}

export function formatSubmissionHttpError(status: number, rawBody: string): string {
  const raw = String(rawBody || '').trim()
  const lower = raw.toLowerCase()

  if (
    status === 521 ||
    status === 522 ||
    status === 523 ||
    status === 524 ||
    status >= 500 ||
    lower.includes('cloudflare') ||
    lower.includes('origin_down')
  ) {
    return 'Email delivery server is temporarily unavailable. Please try again in a few minutes or use your email app.'
  }

  if (status === 429) {
    return 'Too many requests right now. Please wait a minute and try again.'
  }

  if (raw.startsWith('{')) {
    try {
      const parsed = JSON.parse(raw)
      const msg = typeof parsed?.message === 'string' ? parsed.message.trim() : ''
      if (msg && msg.length <= 160 && !msg.includes('http')) {
        return msg
      }
    } catch {
      // ignore invalid JSON
    }
  }

  return `Could not send report (HTTP ${status}). Please try again or use your email app.`
}

export function buildBugReportMailtoUrl(
  input: Pick<BugReportPayload, 'category' | 'title' | 'description'>,
  recipientEmail: string,
  appVersion: string
): string {
  const category = String(input?.category || 'Other').trim() || 'Other'
  const description = String(input?.description || '').trim()
  const summarySource = String(input?.title || description).replace(/\s+/g, ' ').trim()
  const shortSummary =
    summarySource.length <= 60 ? summarySource : `${summarySource.slice(0, 57).trimEnd()}...`

  const subject = `[MyCinema Bug v${appVersion}] [${category}] ${shortSummary || 'Issue Report'}`
  const body = [
    description,
    '',
    '---',
    `Category: ${category}`,
    `App Version: ${appVersion}`,
    `Platform: ${process.platform} (${process.arch})`,
    'Note: Please attach any screenshots or log files before sending.'
  ].join('\n')

  return `mailto:${encodeURIComponent(recipientEmail)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`
}

export function sanitizeAttachmentFilename(rawName: string, fallbackIndex: number): string {
  const base = path.basename(String(rawName || '').trim())
    .replace(/[\r\n\t\0<>:"/\\|?*]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim()

  if (!base || base === '.' || base === '..') {
    return `attachment-${fallbackIndex + 1}.bin`
  }

  return base.slice(0, 120)
}

function toUint8Array(raw: Uint8Array | ArrayBuffer | number[]): Uint8Array {
  if (raw instanceof Uint8Array) return raw
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw)
  if (Array.isArray(raw)) return Uint8Array.from(raw)
  return new Uint8Array(0)
}

export function validateBugReportInput(input: BugReportPayload):
  | { valid: true; data: ValidatedBugReport }
  | { valid: false; error: string } {
  const rawCategory = String(input?.category || '').trim()
  const category = (BUG_REPORT_CATEGORIES as readonly string[]).includes(rawCategory)
    ? rawCategory
    : 'Other'

  const title = String(input?.title || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, BUG_REPORT_MAX_TITLE_LENGTH)

  const description = String(input?.description || '').trim()
  if (description.length < BUG_REPORT_MIN_DESCRIPTION_LENGTH) {
    return {
      valid: false,
      error: `Please describe the issue in at least ${BUG_REPORT_MIN_DESCRIPTION_LENGTH} characters.`
    }
  }
  if (description.length > BUG_REPORT_MAX_DESCRIPTION_LENGTH) {
    return {
      valid: false,
      error: `Description is too long (maximum ${BUG_REPORT_MAX_DESCRIPTION_LENGTH} characters).`
    }
  }

  const contactEmail = String(input?.contactEmail || '').trim().toLowerCase()
  if (contactEmail) {
    const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
    if (!emailPattern.test(contactEmail)) {
      return {
        valid: false,
        error: 'Please enter a valid contact email address or leave it blank.'
      }
    }
  }

  const rawAttachments = Array.isArray(input?.attachments) ? input.attachments : []
  if (rawAttachments.length > BUG_REPORT_MAX_FILES) {
    return {
      valid: false,
      error: `You can attach up to ${BUG_REPORT_MAX_FILES} files per report.`
    }
  }

  const attachments: NormalizedAttachment[] = []
  let totalBytes = 0

  for (let i = 0; i < rawAttachments.length; i += 1) {
    const item = rawAttachments[i]
    const safeName = sanitizeAttachmentFilename(item?.name || '', i)
    const ext = path.extname(safeName).toLowerCase()

    if (!ext || !BUG_REPORT_ALLOWED_EXTENSIONS.has(ext)) {
      return {
        valid: false,
        error: `Unsupported file type "${safeName}". Please attach screenshots, short screen recordings, logs, PDFs, or text/zip files.`
      }
    }

    const bytes = toUint8Array(item?.bytes)
    if (bytes.byteLength === 0) {
      return {
        valid: false,
        error: `Attached file "${safeName}" is empty.`
      }
    }

    totalBytes += bytes.byteLength
    if (totalBytes > BUG_REPORT_MAX_TOTAL_BYTES) {
      return {
        valid: false,
        error: 'Total attachment size exceeds the 8 MB limit. Please remove large files or trim recordings.'
      }
    }

    attachments.push({
      name: safeName,
      type: String(item?.type || 'application/octet-stream').trim() || 'application/octet-stream',
      bytes
    })
  }

  return {
    valid: true,
    data: {
      category,
      title,
      description,
      contactEmail,
      includeDiagnostics: input?.includeDiagnostics !== false,
      attachments
    }
  }
}

export function buildBugDiagnostics(appVersion: string): string {
  const totalMemGb = (os.totalmem() / (1024 ** 3)).toFixed(2)
  const freeMemGb = (os.freemem() / (1024 ** 3)).toFixed(2)
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'unknown'

  return [
    `App Version: ${appVersion}`,
    `Platform: ${process.platform} (${process.arch})`,
    `OS Release: ${os.release()}`,
    `Electron: ${process.versions.electron || 'n/a'}`,
    `Chromium: ${process.versions.chrome || 'n/a'}`,
    `Node: ${process.versions.node || 'n/a'}`,
    `Memory: ${freeMemGb} GB free / ${totalMemGb} GB total`,
    `Timezone: ${timezone}`,
    `Reported At (UTC): ${new Date().toISOString()}`
  ].join('\n')
}

export function deriveSubjectSummary(data: ValidatedBugReport): string {
  const source = data.title || data.description.replace(/\s+/g, ' ').trim()
  if (source.length <= 64) return source
  return `${source.slice(0, 61).trimEnd()}...`
}

export async function submitBugReport(
  input: BugReportPayload,
  options: SubmitBugReportOptions
): Promise<BugReportResult & { submittedAt?: number }> {
  const now = options.now ?? Date.now()
  if (
    typeof options.lastSubmittedAt === 'number' &&
    options.lastSubmittedAt > 0 &&
    now - options.lastSubmittedAt < BUG_REPORT_COOLDOWN_MS
  ) {
    const remainingSec = Math.ceil((BUG_REPORT_COOLDOWN_MS - (now - options.lastSubmittedAt)) / 1000)
    return {
      error: `Please wait ${remainingSec}s before sending another bug report.`
    }
  }

  const validated = validateBugReportInput(input)
  if (!validated.valid) {
    return { error: validated.error }
  }

  const { data } = validated
  const recipientEmail = String(options.recipientEmail || '').trim()
  if (!recipientEmail || !recipientEmail.includes('@')) {
    return { error: 'Developer notification email is not configured.' }
  }

  const appVersion = String(options.appVersion || 'unknown').trim() || 'unknown'
  const subjectSummary = deriveSubjectSummary(data)
  const subject = `[MyCinema Bug v${appVersion}] [${data.category}] ${subjectSummary}`
  const diagnosticsText = data.includeDiagnostics
    ? buildBugDiagnostics(appVersion)
    : 'System diagnostics opted out by user.'

  const targetUrl =
    String(options.endpointUrl || '').trim() ||
    `https://formsubmit.co/ajax/${encodeURIComponent(recipientEmail)}`
  const isForminit = /forminit\.com/i.test(targetUrl)

  const formData = new FormData()
  if (isForminit) {
    if (data.contactEmail) {
      formData.append('fi-sender-email', data.contactEmail)
    }
    formData.append('fi-text-category', data.category)
    if (data.title) {
      formData.append('fi-text-summary', data.title)
    }
    formData.append('fi-text-message', data.description)
    formData.append('fi-text-appVersion', appVersion)
    formData.append('fi-text-diagnostics', diagnosticsText)

    data.attachments.forEach((file) => {
      const bufferCopy = Uint8Array.from(file.bytes)
      const blob = new Blob([bufferCopy.buffer], { type: file.type })
      formData.append('fi-file-attachments[]', blob, file.name)
    })
  } else {
    formData.append('_subject', subject)
    formData.append('_captcha', 'false')
    formData.append('_template', 'table')
    formData.append('App_Version', appVersion)
    formData.append('Category', data.category)
    formData.append('Issue_Summary', data.title || '(Not specified)')
    formData.append('Problem_Description', data.description)
    formData.append('User_Contact_Email', data.contactEmail || 'Not provided')
    if (data.contactEmail) {
      formData.append('email', data.contactEmail)
      formData.append('_replyto', data.contactEmail)
    }
    formData.append('Attachments_Included', String(data.attachments.length))
    if (data.attachments.length > 0) {
      formData.append(
        'Attachment_Names',
        data.attachments.map((file) => `${file.name} (${(file.bytes.byteLength / 1024).toFixed(1)} KB)`).join(', ')
      )
    }
    formData.append('System_Diagnostics', diagnosticsText)

    data.attachments.forEach((file, index) => {
      const bufferCopy = Uint8Array.from(file.bytes)
      const blob = new Blob([bufferCopy.buffer], { type: file.type })
      formData.append(`attachment_${index + 1}`, blob, file.name)
    })
  }

  const fetchFn = options.fetchFn || fetch

  try {
    const response = await fetchFn(
      targetUrl,
      {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'User-Agent': `MyCinema/${appVersion} (Electron; BugReport)`
        },
        body: formData
      }
    )

    if (!response.ok) {
      const text = await response.text().catch(() => '')
      return {
        error: formatSubmissionHttpError(response.status, text)
      }
    }

    const resJson: any = await response.json().catch(() => ({ success: 'true' }))
    if (resJson && (resJson.success === false || resJson.success === 'false')) {
      return {
        error: resJson.message || 'Email delivery service rejected the bug report. Please try again.'
      }
    }

    return {
      ok: true,
      message: resJson?.message || 'Bug report sent successfully! Thank you for helping improve MyCinema.',
      submittedAt: now
    }
  } catch (err: any) {
    return {
      error: err?.message || 'Could not send bug report. Please check your internet connection.'
    }
  }
}
