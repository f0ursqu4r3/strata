/**
 * Remember the outcome of recent agent commands by key.
 * A retry with the same key gets the first outcome, so the change applies once.
 * Failed commands are not kept, so a retry can try again.
 */
export function createIdempotencyCache<T>(limit = 200) {
  const entries = new Map<string, Promise<T>>()
  return {
    run(key: string | undefined, work: () => Promise<T>): Promise<T> {
      if (!key) return work()
      const known = entries.get(key)
      if (known) return known
      const pending = work()
      entries.set(key, pending)
      pending.catch(() => {
        if (entries.get(key) === pending) entries.delete(key)
      })
      while (entries.size > limit) {
        const oldest = entries.keys().next().value
        if (oldest === undefined) break
        entries.delete(oldest)
      }
      return pending
    },
  }
}
