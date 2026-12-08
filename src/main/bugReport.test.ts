import assert from 'node:assert/strict'
import {
  BUG_REPORT_COOLDOWN_MS,
  BUG_REPORT_MAX_FILES,
  BUG_REPORT_MAX_TOTAL_BYTES,
  buildBugReportMailtoUrl,
  formatSubmissionHttpError,
  sanitizeAttachmentFilename,
  submitBugReport,
  validateBugReportInput
} from './bugReport'

async function runTests() {
  // 1. Filename sanitization strips directory traversal and unsafe characters
  assert.equal(sanitizeAttachmentFilename('../../weird\\shot:1?.png', 0), 'shot_1_.png')
  assert.equal(sanitizeAttachmentFilename('   ', 2), 'attachment-3.bin')

  // 2. Description length & email validation
  const shortDesc = validateBugReportInput({
    category: 'FocusTube',
    description: 'too short'
  })
  assert.equal(shortDesc.valid, false)

  const badEmail = validateBugReportInput({
    category: 'FocusTube',
    description: 'Playback stops right after seeking forward ten seconds.',
    contactEmail: 'not-an-email'
  })
  assert.equal(badEmail.valid, false)

  // 3. Disallowed extensions & empty files rejected
  const disallowedExt = validateBugReportInput({
    category: 'Other',
    description: 'App crashed when opening installer helper.',
    attachments: [{ name: 'payload.exe', bytes: Uint8Array.from([1, 2, 3]) }]
  })
  assert.equal(disallowedExt.valid, false)

  const emptyFile = validateBugReportInput({
    category: 'Other',
    description: 'App crashed when opening player window.',
    attachments: [{ name: 'empty.log', bytes: new Uint8Array(0) }]
  })
  assert.equal(emptyFile.valid, false)

  // 4. Max file count and total byte size limits enforced
  const tooManyFiles = validateBugReportInput({
    category: 'UI / Themes',
    description: 'Theme colors look broken in light mode.',
    attachments: Array.from({ length: BUG_REPORT_MAX_FILES + 1 }, (_, i) => ({
      name: `shot-${i}.png`,
      bytes: Uint8Array.from([1, 2, 3])
    }))
  })
  assert.equal(tooManyFiles.valid, false)

  const oversized = validateBugReportInput({
    category: 'Video Player / Playback',
    description: 'Stuttering on 4K MKV playback with subtitles.',
    attachments: [
      {
        name: 'recording.mp4',
        bytes: new Uint8Array(BUG_REPORT_MAX_TOTAL_BYTES + 1)
      }
    ]
  })
  assert.equal(oversized.valid, false)

  // 5. Cooldown guard blocks immediate repeat submission
  const cooldownBlocked = await submitBugReport(
    {
      category: 'Other',
      description: 'Valid problem description with enough detail.'
    },
    {
      recipientEmail: 'dev@example.com',
      appVersion: '2.3.0',
      now: 100_000,
      lastSubmittedAt: 100_000 - (BUG_REPORT_COOLDOWN_MS - 5000)
    }
  )
  assert.ok(cooldownBlocked.error?.includes('wait'))

  // 6. Successful multipart FormData submission with attachments + diagnostics
  let capturedUrl = ''
  let capturedInit: RequestInit | undefined

  const mockFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    capturedUrl = String(url)
    capturedInit = init
    return new Response(JSON.stringify({ success: 'true', message: 'Report emailed' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    })
  }) as typeof fetch

  const result = await submitBugReport(
    {
      category: 'Video Player / Playback',
      title: 'Audio out of sync after seek',
      description: 'When seeking in MKV files, audio lags behind video by ~2 seconds.',
      contactEmail: 'User@Example.com',
      includeDiagnostics: true,
      attachments: [
        {
          name: '../screenshot.png',
          type: 'image/png',
          bytes: Uint8Array.from([137, 80, 78, 71])
        },
        {
          name: 'player-error.log',
          type: 'text/plain',
          bytes: new TextEncoder().encode('mpv seek warning')
        }
      ]
    },
    {
      recipientEmail: 'dev@example.com',
      appVersion: '2.3.0',
      fetchFn: mockFetch,
      now: 500_000
    }
  )

  assert.equal(result.ok, true)
  assert.equal(result.submittedAt, 500_000)
  assert.equal(capturedUrl, 'https://formsubmit.co/ajax/dev%40example.com')
  assert.equal(capturedInit?.method, 'POST')
  assert.ok(capturedInit?.body instanceof FormData)

  const sentForm = capturedInit.body as FormData
  assert.equal(
    sentForm.get('_subject'),
    '[MyCinema Bug v2.3.0] [Video Player / Playback] Audio out of sync after seek'
  )
  assert.equal(sentForm.get('User_Contact_Email'), 'user@example.com')
  assert.equal(sentForm.get('_replyto'), 'user@example.com')
  assert.equal(sentForm.get('Attachments_Included'), '2')
  assert.ok(String(sentForm.get('System_Diagnostics')).includes('App Version: 2.3.0'))

  const firstAttachment = sentForm.get('attachment_1')
  const secondAttachment = sentForm.get('attachment_2')
  assert.ok(firstAttachment instanceof File)
  assert.equal(firstAttachment.name, 'screenshot.png')
  assert.ok(secondAttachment instanceof File)
  assert.equal(secondAttachment.name, 'player-error.log')

  // 7. Diagnostics opt-out respected
  await submitBugReport(
    {
      category: 'UnknownCategory',
      description: 'Opted out diagnostics test description.',
      includeDiagnostics: false
    },
    {
      recipientEmail: 'dev@example.com',
      appVersion: '2.3.0',
      fetchFn: mockFetch,
      now: 600_000
    }
  )
  const optedOutForm = capturedInit?.body as FormData
  assert.equal(optedOutForm.get('Category'), 'Other')
  assert.equal(optedOutForm.get('System_Diagnostics'), 'System diagnostics opted out by user.')

  // 8. Cloudflare 521 raw JSON is sanitized into a friendly user message
  const friendly521 = formatSubmissionHttpError(
    521,
    '{"type":"https://developers.cloudflare.com/...","title":"Error 521: Web server is down","zone":"formsubmit.co"}'
  )
  assert.ok(!friendly521.includes('cloudflare.com'))
  assert.ok(friendly521.includes('temporarily unavailable'))

  // 9. Custom endpointUrl override and mailto fallback builder
  await submitBugReport(
    {
      category: 'UI / Themes',
      description: 'Testing custom worker endpoint routing.'
    },
    {
      recipientEmail: 'dev@example.com',
      appVersion: '2.3.0',
      endpointUrl: 'https://worker.example.com/bug-report',
      fetchFn: mockFetch,
      now: 700_000
    }
  )
  assert.equal(capturedUrl, 'https://worker.example.com/bug-report')

  const mailto = buildBugReportMailtoUrl(
    { category: 'Other', description: 'Just checking fallback mailto' },
    'dev@example.com',
    '2.3.0'
  )
  assert.ok(mailto.startsWith('mailto:dev%40example.com?subject='))
  assert.ok(mailto.includes('Just%20checking%20fallback%20mailto'))

  // 10. Forminit endpoint formats fields with fi-* block prefixes and fi-file-attachments[]
  await submitBugReport(
    {
      category: 'FocusTube',
      description: 'Testing Forminit fi-* block field formatting.',
      contactEmail: 'tester@example.com',
      attachments: [
        {
          name: 'bug.png',
          type: 'image/png',
          bytes: Uint8Array.from([137, 80, 78, 71])
        }
      ]
    },
    {
      recipientEmail: 'dev@example.com',
      appVersion: '2.3.0',
      endpointUrl: 'https://forminit.com/f/rwr1gwupjqm',
      fetchFn: mockFetch,
      now: 800_000
    }
  )
  assert.equal(capturedUrl, 'https://forminit.com/f/rwr1gwupjqm')
  const forminitForm = capturedInit?.body as FormData
  assert.equal(forminitForm.get('fi-sender-email'), 'tester@example.com')
  assert.equal(forminitForm.get('fi-text-category'), 'FocusTube')
  assert.equal(forminitForm.get('fi-text-message'), 'Testing Forminit fi-* block field formatting.')
  assert.equal(forminitForm.get('fi-text-appVersion'), '2.3.0')
  const forminitFile = forminitForm.get('fi-file-attachments[]')
  assert.ok(forminitFile instanceof File)
  assert.equal(forminitFile.name, 'bug.png')

  console.log('All bugReport tests passed!')
}

runTests().catch((err) => {
  console.error(err)
  process.exit(1)
})
