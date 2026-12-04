import { describe, expect, it, vi } from 'vitest'
import { createIdempotencyCache } from '@/lib/agent-idempotency'
import { parseRequestId } from '@/lib/agent-protocol'

describe('createIdempotencyCache', () => {
  it('runs work every time when there is no key', async () => {
    const cache = createIdempotencyCache<number>()
    const work = vi.fn(async () => 1)
    await cache.run(undefined, work)
    await cache.run(undefined, work)
    expect(work).toHaveBeenCalledTimes(2)
  })

  it('runs keyed work once and returns the first result', async () => {
    const cache = createIdempotencyCache<number>()
    let count = 0
    const work = vi.fn(async () => ++count)
    expect(await cache.run('k', work)).toBe(1)
    expect(await cache.run('k', work)).toBe(1)
    expect(work).toHaveBeenCalledTimes(1)
  })

  it('shares one run between concurrent calls', async () => {
    const cache = createIdempotencyCache<number>()
    const work = vi.fn(() => new Promise<number>((resolve) => setTimeout(() => resolve(7), 5)))
    const results = await Promise.all([cache.run('k', work), cache.run('k', work)])
    expect(results).toEqual([7, 7])
    expect(work).toHaveBeenCalledTimes(1)
  })

  it('does not keep failures, so a retry runs again', async () => {
    const cache = createIdempotencyCache<number>()
    const work = vi.fn().mockRejectedValueOnce(new Error('no')).mockResolvedValueOnce(2)
    await expect(cache.run('k', work)).rejects.toThrow('no')
    expect(await cache.run('k', work)).toBe(2)
    expect(work).toHaveBeenCalledTimes(2)
  })

  it('forgets the oldest key past the limit', async () => {
    const cache = createIdempotencyCache<number>(2)
    const work = vi.fn(async () => 1)
    await cache.run('a', work)
    await cache.run('b', work)
    await cache.run('c', work)
    await cache.run('a', work)
    expect(work).toHaveBeenCalledTimes(4)
    await cache.run('c', work)
    expect(work).toHaveBeenCalledTimes(4)
  })
})

describe('parseRequestId', () => {
  it('returns undefined when absent', () => {
    expect(parseRequestId({ action: 'add' })).toBeUndefined()
    expect(parseRequestId(null)).toBeUndefined()
  })

  it('accepts a safe key', () => {
    expect(parseRequestId({ requestId: 'retry-1_a.b' })).toBe('retry-1_a.b')
  })

  it.each([5, '', 'has space', 'x'.repeat(65), '../etc'])('rejects %j', (requestId) => {
    expect(() => parseRequestId({ requestId })).toThrow('requestId')
  })
})
