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

describe('settings store: boardTitleLines', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }))
  })

  it('defaults to 3 lines', () => {
    expect(freshStore().boardTitleLines).toBe(3)
  })

  it('persists a changed value across store instances', () => {
    freshStore().setBoardTitleLines(2)

    expect(freshStore().boardTitleLines).toBe(2)
  })

  it.each([0, 4, 2.5, 'two', null])('falls back to 3 for a stored %s', (bad) => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ theme: 'github-light', fontSize: 14, boardTitleLines: bad }),
    )

    expect(freshStore().boardTitleLines).toBe(3)
  })

  it('uses the default when stored settings predate the field', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ theme: 'github-light', fontSize: 14 }))

    expect(freshStore().boardTitleLines).toBe(3)
  })
})
