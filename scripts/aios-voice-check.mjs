// Quick diagnostic: is the voice orb actually rendered, and is its toggle findable?
import { chromium } from 'playwright'
import os from 'node:os'
import path from 'node:path'

const BASE = 'http://127.0.0.1:3001'
const OUT = path.join(os.homedir(), 'Dev', 'AI-OS', 'ops', 'screenshots')

// No bundled chromium in this checkout — drive the system Chrome install.
const browser = await chromium.launch({ channel: 'chrome' })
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
})
const page = await ctx.newPage()

await page.goto(`${BASE}/chat/main`, { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(6000)

const orb = page.locator('button[aria-label="Hold to talk"]')
const orbCount = await orb.count()
const disabledOrb = await page
  .locator('button[aria-label*="not supported"]')
  .count()

console.log('URL              :', page.url())
console.log('Orb (hold-to-talk):', orbCount)
console.log('Orb (unsupported) :', disabledOrb)

// localStorage settings blob — what is voiceOrbEnabled actually set to?
const stored = await page.evaluate(() => {
  const out = {}
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i)
    if (/setting|voice|claude-ui/i.test(k)) out[k] = localStorage.getItem(k)
  }
  return out
})
console.log('stored settings  :', JSON.stringify(stored).slice(0, 600))

await page.screenshot({ path: path.join(OUT, 'voice-check-chat.png') })

// The /settings ROUTE is a different (upstream) screen. The voice-orb toggle
// lives in the settings DIALOG, opened from the gear by the user chip.
await page.goto(`${BASE}/settings`, { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(3000)
console.log(
  'Toggle on /settings route:',
  await page.locator('[aria-label="Enable voice orb"]').count(),
)

await page.goto(`${BASE}/chat/main`, { waitUntil: 'domcontentloaded' })
await page.waitForTimeout(5000)
// Gear button sits in the sidebar footer next to the user chip.
const gear = page.locator('footer button, aside button').filter({ has: page.locator('svg') })
const candidates = await page.locator('button').all()
for (const btn of candidates) {
  const label = (await btn.getAttribute('aria-label')) || ''
  if (/setting/i.test(label)) {
    console.log('gear aria-label:', label)
    await btn.click()
    break
  }
}
await page.waitForTimeout(2500)
console.log(
  'Toggle in dialog (before Appearance):',
  await page.locator('[aria-label="Enable voice orb"]').count(),
)
// Click the Appearance nav item inside the dialog.
const appearance = page.getByRole("button", { name: /^theme$/i }).first()
if (await appearance.count()) {
  await appearance.click()
  await page.waitForTimeout(1500)
}
console.log(
  'Toggle in dialog (after Appearance):',
  await page.locator('[aria-label="Enable voice orb"]').count(),
)
await page.screenshot({ path: path.join(OUT, 'voice-check-settings.png') })

await browser.close()
