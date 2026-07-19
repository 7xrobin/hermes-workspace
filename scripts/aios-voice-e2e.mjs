/**
 * AI-OS voice orb — REAL browser end-to-end test.
 *
 * Drives the actual MediaRecorder capture path using Chrome's fake audio
 * device, so it exercises the exact blob the browser produces. Testing with
 * ffmpeg-generated files instead of this path is what let a decoder bug
 * ("Local transcription failed: End of file") reach the user.
 *
 * Requires /tmp/fakemic.wav (48kHz mono PCM). Run the workspace first.
 */
import { chromium } from 'playwright'
import os from 'node:os'
import path from 'node:path'

const BASE = 'http://127.0.0.1:3001'
const OUT = path.join(os.homedir(), 'Dev', 'AI-OS', 'ops', 'screenshots')
const HOLD_MS = Number(process.env.HOLD_MS ?? 3000)

const browser = await chromium.launch({
  channel: 'chrome',
  args: [
    '--use-fake-device-for-media-capture',
    '--use-fake-ui-for-media-stream',
    '--use-file-for-fake-audio-capture=/tmp/fakemic.wav',
    '--autoplay-policy=no-user-gesture-required',
  ],
})
const ctx = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  permissions: ['microphone'],
})
await ctx.addInitScript(() => {
  try {
    localStorage.setItem('claude-theme', 'jarvis')
    localStorage.setItem('claude-onboarding-complete', 'true')
    localStorage.setItem('claude-onboarding-completed', 'true')
    localStorage.setItem('claude-configured', 'true')
  } catch {}

  // System Chrome ignores --use-file-for-fake-audio-capture, so the fake mic
  // is pure silence (measured RMS ~0.0002) and Whisper correctly returns "".
  // To exercise the pipeline with REAL speech, hand the orb a MediaStream we
  // synthesize from Hermes' own TTS. Everything downstream — MediaRecorder,
  // the WAV re-encode, the upload — is the untouched production path.
  const realGetUserMedia =
    navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
  navigator.mediaDevices.getUserMedia = async (constraints) => {
    if (!constraints?.audio) return realGetUserMedia(constraints)
    const res = await fetch('/api/audio/speak', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'What is on the Kyron roadmap?' }),
    })
    const { audioDataUrl } = await res.json()
    // CSP's connect-src has no data:, so decode by hand rather than fetch().
    const b64 = audioDataUrl.split(',')[1]
    const bin = atob(b64)
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    const actx = new AudioContext()
    const buffer = await actx.decodeAudioData(bytes.buffer)
    const dest = actx.createMediaStreamDestination()
    const src = actx.createBufferSource()
    src.buffer = buffer
    src.loop = true
    src.connect(dest)
    src.start()
    return dest.stream
  }
})
const page = await ctx.newPage()

// Capture what the orb actually sends and gets back.
page.on('response', async (res) => {
  if (!res.url().includes('/api/audio/')) return
  const endpoint = res.url().split('/api/audio/')[1]
  let detail = ''
  try {
    const body = await res.json()
    detail =
      typeof body.transcript === 'string'
        ? `transcript=${JSON.stringify(body.transcript)}`
        : body.audioDataUrl
          ? `audio=${body.audioDataUrl.length}b`
          : JSON.stringify(body).slice(0, 220)
  } catch {
    detail = '(non-JSON)'
  }
  console.log(`  [${res.status()}] ${endpoint}  ${detail}`)
})
page.on('request', (req) => {
  if (req.url().includes('/api/audio/transcribe')) {
    const post = req.postData() || ''
    const mime = /"mimeType":"([^"]+)"/.exec(post)?.[1] ?? '?'
    console.log(`  -> upload: ${post.length}b, mimeType=${mime}`)
  }
})

page.on('console', (m) => {
  const t = m.text()
  if (/orb|audio|mic|record|denied|error/i.test(t)) console.log('  console:', t.slice(0, 200))
})
page.on('pageerror', (e) => console.log('  pageerror:', String(e).slice(0, 200)))

await page.goto(`${BASE}/chat/main`, { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(7000)

const orb = page.locator('button[aria-label="Hold to talk"]')
if ((await orb.count()) === 0) {
  console.error('FAIL: orb not rendered')
  await browser.close()
  process.exit(1)
}

const box = await orb.boundingBox()
const cx = box.x + box.width / 2
const cy = box.y + box.height / 2

console.log(`\n== Hold ${HOLD_MS}ms (fake mic speaks a phrase) ==`)
console.log('  orb box:', JSON.stringify(box))
// Probe getUserMedia directly — if this fails, capture never starts.
const gum = await page.evaluate(async () => {
  try {
    const s = await navigator.mediaDevices.getUserMedia({ audio: true })
    const tracks = s.getTracks().length
    s.getTracks().forEach((t) => t.stop())
    return `ok, tracks=${tracks}, MediaRecorder=${typeof MediaRecorder}`
  } catch (e) {
    return 'FAILED: ' + String(e)
  }
})
console.log('  getUserMedia probe:', gum)

// What element is actually on top at the orb's centre?
const topEl = await page.evaluate(
  ([x, y]) => {
    const el = document.elementFromPoint(x, y)
    return el ? `${el.tagName}[${el.getAttribute('aria-label') ?? ''}]` : 'none'
  },
  [cx, cy],
)
console.log('  elementFromPoint:', topEl)

await orb.dispatchEvent('pointerdown')
await page.waitForTimeout(HOLD_MS)
await orb.dispatchEvent('pointerup')

// Wait for transcription + submit.
await page.waitForTimeout(9000)
const bubble = await page
  .locator('.pointer-events-auto.max-w-\\[min\\(60vw\\,340px\\)\\]')
  .first()
  .innerText()
  .catch(() => '(no bubble)')
console.log('  orb bubble:', JSON.stringify(bubble))
await page.screenshot({ path: path.join(OUT, 'voice-e2e-after-hold.png') })

// Now the mis-tap case that produced the decoder error.
console.log('\n== Quick tap (the case that used to 400) ==')
await page.mouse.move(cx, cy)
await page.mouse.down()
await page.waitForTimeout(80)
await page.mouse.up()
await page.waitForTimeout(4000)
const bubble2 = await page
  .locator('.pointer-events-auto.max-w-\\[min\\(60vw\\,340px\\)\\]')
  .first()
  .innerText()
  .catch(() => '(no bubble)')
console.log('  orb bubble:', JSON.stringify(bubble2))

await browser.close()
