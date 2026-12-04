import { describe, it, expect, beforeEach, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { useSettingsStore } from '@/stores/settings'

const STORAGE_KEY = 'strata-settings'

function freshStore() {
  setActivePinia(createPinia())
  return useSettingsStore()
}

describe('settings store: outlineRevealMode', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }))
  })

  it('defaults to nearest-parent', () => {
    expect(freshStore().outlineRevealMode).toBe('nearest-parent')
  })

  it('persists a changed mode across store instances', () => {
    freshStore().setOutlineRevealMode('expand')

    expect(freshStore().outlineRevealMode).toBe('expand')
  })

  it('falls back to nearest-parent for an unknown stored value', () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ theme: 'github-light', fontSize: 14, outlineRevealMode: 'bogus' }),
    )

    expect(freshStore().outlineRevealMode).toBe('nearest-parent')
  })

  it('uses the default when stored settings predate the field', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ theme: 'github-light', fontSize: 14 }))

    expect(freshStore().outlineRevealMode).toBe('nearest-parent')
  })
})
