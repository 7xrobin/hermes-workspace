import { describe, expect, it } from 'vitest'
import { MOBILE_HAMBURGER_NAV_ITEMS } from './mobile-hamburger-menu'
import { MOBILE_NAV_TABS } from './mobile-tab-bar'
import { DESKTOP_SIDEBAR_BACKDROP_CLASS } from './workspace-shell'

describe('workspace shell sidebar backdrop', () => {
  it('only spans the desktop sidebar width, not the full viewport', () => {
    expect(DESKTOP_SIDEBAR_BACKDROP_CLASS).toContain('w-[300px]')
    expect(DESKTOP_SIDEBAR_BACKDROP_CLASS).not.toContain('inset-0')
  })
})

const SIX_ENTRIES = [
  { label: 'Hermes', to: '/voice' },
  { label: 'Sessions', to: '/sessions' },
  { label: 'Nightly', to: '/nightly' },
  { label: 'Projects', to: '/projects' },
  { label: 'Terminal', to: '/terminal' },
  { label: 'Settings', to: '/settings' },
]

describe('six-entry navigation', () => {
  it('lists exactly the six entries in the mobile hamburger menu', () => {
    expect(
      MOBILE_HAMBURGER_NAV_ITEMS.map(({ label, to }) => ({ label, to })),
    ).toEqual(SIX_ENTRIES)
  })

  it('lists exactly the six entries in the mobile tab bar', () => {
    expect(MOBILE_NAV_TABS.map(({ label, to }) => ({ label, to }))).toEqual(
      SIX_ENTRIES,
    )
  })
})
