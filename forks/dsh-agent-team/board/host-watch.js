import { setTimeout as delay } from 'node:timers/promises';

// Invalidation only: snapshots are built under fresh authority by the consumer.
export function createBoardFeed() {
  const topics = new Map();
  return {
    changed(root) { for (const notify of topics.get(root) ?? []) notify(); },
    async *watch(root, signal, snapshot) {
      if (signal.aborted) return;
      let dirty = false, wake;
      const notify = () => { dirty = true; wake?.(); };
      const listeners = topics.get(root) ?? new Set();
      topics.set(root, listeners);
      listeners.add(notify);
      signal.addEventListener('abort', notify, { once: true });
      try {
        yield snapshot();
        while (!signal.aborted) {
          if (!dirty) await new Promise(resolve => { wake = resolve; });
          wake = undefined;
          if (signal.aborted) return;
          try { await delay(100, undefined, { signal }); }
          catch (error) { if (signal.aborted) return; throw error; }
          dirty = false;
          yield snapshot();
        }
      } finally {
        signal.removeEventListener('abort', notify);
        listeners.delete(notify);
        if (!listeners.size) topics.delete(root);
      }
    },
  };
}
