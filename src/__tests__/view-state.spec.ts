import { describe, it, expect, beforeEach } from 'vitest'
import { saveViewState, loadViewState, clearViewState } from '@/lib/view-state'

describe('view-state', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('returns null for unknown doc', () => {
    expect(loadViewState('unknown')).toBeNull()
  })

  it('saves and loads collapsed set and zoomId', () => {
    saveViewState('doc-1', ['n-0', 'n-1-2'], 'n-3')
    const state = loadViewState('doc-1')
    expect(state).toEqual({
      collapsed: ['n-0', 'n-1-2'],
      zoomId: 'n-3',
      hiddenBodies: [],
      collapsedColumns: [],
    })
  })

  it('saves and loads hidden bodies', () => {
    saveViewState('doc-1', [], null, ['n-4'])
    expect(loadViewState('doc-1')!.hiddenBodies).toEqual(['n-4'])
  })

  it('loads an empty hiddenBodies list from an entry saved before the field existed', () => {
    localStorage.setItem(
      'strata-view-state',
      JSON.stringify({ docs: { 'doc-1': { collapsed: ['n-0'], zoomId: null, ts: 1 } } }),
    )
    expect(loadViewState('doc-1')).toEqual({
      collapsed: ['n-0'],
      zoomId: null,
      hiddenBodies: [],
      collapsedColumns: [],
    })
  })

  it('saves and loads collapsed board columns', () => {
    saveViewState('doc-1', [], null, [], ['done', 'blocked'])
    expect(loadViewState('doc-1')!.collapsedColumns).toEqual(['done', 'blocked'])
  })

  it('saves null zoomId', () => {
    saveViewState('doc-1', ['n-0'], null)
    const state = loadViewState('doc-1')
    expect(state!.zoomId).toBeNull()
  })

  it('isolates state per document', () => {
    saveViewState('doc-1', ['n-0'], null)
    saveViewState('doc-2', ['n-1'], 'n-5')

    expect(loadViewState('doc-1')!.collapsed).toEqual(['n-0'])
    expect(loadViewState('doc-2')!.collapsed).toEqual(['n-1'])
  })

  it('clears state for a document', () => {
    saveViewState('doc-1', ['n-0'], null)
    clearViewState('doc-1')
    expect(loadViewState('doc-1')).toBeNull()
  })

  it('evicts oldest entries when exceeding max docs', () => {
    for (let i = 0; i < 51; i++) {
      saveViewState(`doc-${i}`, [`n-${i}`], null)
    }
    expect(loadViewState('doc-0')).toBeNull()
    expect(loadViewState('doc-50')).not.toBeNull()
  })
})
