import { setTimeout as delay } from 'node:timers/promises';

// Subscribe before reading so an invalidation during an async snapshot isn't lost.
export function createBoardFeed() {
  const topics = new Map();
  return {
    changed(key) { for (const notify of topics.get(key) ?? []) notify(); },
    async *watch(key, signal, snapshot) {
      if (signal.aborted) return;
      let dirty = false, wake;
      const notify = () => { dirty = true; wake?.(); };
      const keys = new Set();
      const listen = key => {
        if (keys.has(key)) return;
        keys.add(key);
        const listeners = topics.get(key) ?? new Set();
        topics.set(key, listeners);
        listeners.add(notify);
      };
      const unlisten = key => {
        const listeners = topics.get(key);
        listeners.delete(notify);
        if (!listeners.size) topics.delete(key);
        keys.delete(key);
      };
      listen(key);
      signal.addEventListener('abort', notify, { once: true });
      try {
        while (!signal.aborted) {
          dirty = false;
          const frame = await snapshot(listen);
          if (signal.aborted) return;
          for (const topic of keys) if (topic !== key && topic !== frame.teamId) unlisten(topic);
          yield frame;
          if (!dirty && !signal.aborted) await new Promise(resolve => { wake = resolve; });
          wake = undefined;
          if (signal.aborted) return;
          try { await delay(100, undefined, { signal }); }
          catch (error) { if (signal.aborted) return; throw error; }
        }
      } finally {
        signal.removeEventListener('abort', notify);
        for (const topic of keys) unlisten(topic);
      }
    },
  };
}
