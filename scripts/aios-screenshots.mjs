// AI-OS verification screenshots (Playwright, uses already-downloaded chromium).
// Captures: Jarvis theme, Projects page, Voice orb recording state.
// A deterministic fake SpeechRecognition is injected so the orb's "listening"
// state + live transcript render without needing Google's network STT service.
import { chromium } from 'playwright'
import { mkdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const BASE = 'http://127.0.0.1:3001'
const OUT = path.join(os.homedir(), 'Dev', 'AI-OS', 'ops', 'screenshots')
mkdirSync(OUT, { recursive: true })

const initScript = () => {
  // Boot straight into the Jarvis theme + past first-run onboarding.
  try {
    localStorage.setItem('claude-theme', 'jarvis')
    localStorage.setItem('claude-onboarding-complete', 'true')
    localStorage.setItem('claude-onboarding-completed', 'true')
    localStorage.setItem('claude-configured', 'true')
  } catch {}

  // Deterministic fake Web Speech STT for the recording-state screenshot.
  class FakeSpeechRecognition {
    constructor() {
      this.lang = 'en-US'
      this.continuous = true
      this.interimResults = true
      this.onresult = null
      this.onerror = null
      this.onend = null
      this._timer = null
    }
    start() {
      // Emit a live interim transcript shortly after "holding" begins.
      this._timer = setTimeout(() => {
        const results = [
          Object.assign([{ transcript: 'what projects do I have' }], {
            isFinal: false,
          }),
        ]
        this.onresult && this.onresult({ resultIndex: 0, results })
      }, 250)
    }
    stop() {
      if (this._timer) clearTimeout(this._timer)
      this.onend && this.onend()
    }
    abort() {
      if (this._timer) clearTimeout(this._timer)
    }
  }
  window.SpeechRecognition = FakeSpeechRecognition
  window.webkitSpeechRecognition = FakeSpeechRecognition
}

function applyJarvis() {
  const el = document.documentElement
  el.setAttribute('data-theme', 'jarvis')
  el.classList.add('dark')
  el.classList.remove('light')
  el.style.setProperty('color-scheme', 'dark')
}

async function dismissOverlays(page) {
  // Best-effort: close onboarding/tour or any modal.
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press('Escape').catch(() => {})
    await page.waitForTimeout(150)
  }
}

const shot = async (page, name) => {
  const file = path.join(OUT, name)
  await page.screenshot({ path: file })
  console.log('  saved', file)
}

const run = async () => {
  const browser = await chromium.launch({
    channel: 'chrome', // use system Google Chrome (bundled build is version-mismatched)
    headless: true,
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
    ],
  })
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
    permissions: ['microphone'],
  })
  await context.grantPermissions(['microphone'], { origin: BASE })
  await context.addInitScript(initScript)
  const page = await context.newPage()
  page.setDefaultNavigationTimeout(60000)
  page.setDefaultTimeout(30000)
  page.on('pageerror', (e) => console.log('  [pageerror]', e.message))

  const waitConnected = async () => {
    // The connection gate (fresh context re-probes on every reload) must clear
    // before the real UI is visible. auth-check returns authenticated:true, so
    // it self-dismisses; we just wait for the button text to be gone.
    await page
      .waitForFunction(
        () =>
          !document.body.innerText.includes('Auto-Start Hermes Agent Gateway') &&
          !document.body.innerText.includes("connect your backend"),
        { timeout: 40000 },
      )
      .catch(() => console.log('  (connection gate did not clear)'))
    await page.waitForTimeout(800)
  }

  const waitFor = async (desc, locator) => {
    await locator
      .first()
      .waitFor({ timeout: 60000 })
      .then(() => console.log(`  ready: ${desc}`))
      .catch(() => console.log(`  (timeout waiting for ${desc})`))
  }

  console.log('1) Jarvis theme (chat surface)…')
  await page.goto(`${BASE}/chat/main`, { waitUntil: 'domcontentloaded' })
  await waitConnected()
  await waitFor('chat composer', page.locator('[aria-label="Send message"]'))
  await dismissOverlays(page)
  await page.evaluate(applyJarvis)
  await page.waitForTimeout(1500)
  await shot(page, 'jarvis-theme.png')

  console.log('2) Projects page…')
  await page.goto(`${BASE}/projects`, { waitUntil: 'domcontentloaded' })
  await waitConnected()
  await waitFor('project cards', page.getByText('Discuss in chat', { exact: false }))
  await page.evaluate(applyJarvis)
  await page.waitForTimeout(1000)
  await shot(page, 'projects-page.png')

  console.log('3) Voice orb recording state…')
  await page.goto(`${BASE}/chat/main`, { waitUntil: 'domcontentloaded' })
  await waitConnected()
  await waitFor('chat composer', page.locator('[aria-label="Send message"]'))
  await dismissOverlays(page)
  await page.evaluate(applyJarvis)
  const orb = page.locator('[aria-label="Hold to talk"]')
  // Simulate push-to-talk: pointerdown enters "listening".
  await orb.dispatchEvent('pointerdown').catch((e) => console.log('  pd:', e.message))
  await page.waitForTimeout(1000) // let the interim transcript arrive
  await shot(page, 'voice-orb-recording.png')
  await orb.dispatchEvent('pointerup').catch(() => {})

  await browser.close()
  console.log('done.')
}

run().catch((e) => {
  console.error('FAILED:', e)
  process.exit(1)
})
