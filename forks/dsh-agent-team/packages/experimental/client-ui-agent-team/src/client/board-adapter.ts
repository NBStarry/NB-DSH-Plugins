import { useCallback, useSyncExternalStore } from 'react'
import type { z } from 'zod'
import { imageDataSchema, imageRefSchema, remoteContribution, requests, snapshotSchema, visualSnapshotSchema } from '../../../../../board/contract.js'

export type BoardSnapshot = z.infer<typeof snapshotSchema>
export type BoardImageRef = z.infer<typeof imageRefSchema>
export type BoardVisualSnapshot = z.infer<typeof visualSnapshotSchema>
type PostRequest = Omit<z.infer<typeof requests.postUserMessage>, 'sessionId'>
type OverviewRequest = Omit<z.infer<typeof requests.updateOverview>, 'sessionId'>
type BoardState = { status: 'loading' | 'ready' | 'error' | 'unavailable'; snapshot: BoardSnapshot | null; lastError: Error | null; unreadCount: number }
type Reply = { ok: true; value: unknown } | { ok: false; error: unknown }
type Watch = AsyncIterable<unknown> & { dispose(): void }
export type BoardRemote = {
  watch(request: { sessionId: string }): Watch
  snapshot(request: { sessionId: string }): Promise<Reply>
  readImage(request: { sessionId: string; imageId: string }): Promise<Reply>
  postUserMessage(request: PostRequest & { sessionId: string }): Promise<Reply>
  updateOverview(request: OverviewRequest & { sessionId: string }): Promise<Reply>
  interruptMember(request: { sessionId: string; target: string }): Promise<Reply>
}
type Mount = (contribution: typeof remoteContribution) => Promise<{ api: BoardRemote; dispose: () => void | Promise<void> }>
const INITIAL: BoardState = { status: 'loading', snapshot: null, lastError: null, unreadCount: 0 }
const CONFLICT = 'team-board/revision-conflict'

function asError(cause: unknown): Error & { code?: string | undefined } {
  if (cause instanceof Error) return cause
  const error = cause as { message?: string; code?: string } | null
  return Object.assign(new Error(error?.message ?? String(cause)), { code: error?.code })
}
function unavailable() {
  return Object.assign(new Error('Team Board is unavailable on this Host.'), { code: 'team-board/unavailable' })
}
function newer(next: BoardSnapshot, current: BoardSnapshot | null) {
  return current?.isTeam && next.isTeam && next.teamId === current.teamId
    && next.latestBoardSeq >= current.latestBoardSeq && next.overview.revision >= current.overview.revision
    && (next.latestBoardSeq > current.latestBoardSeq || next.overview.revision > current.overview.revision)
}
function isUnavailable(error: Error & { code?: string | undefined }) {
  return ['team-board/unavailable', 'gateway/method-unavailable', 'gateway/service-unavailable', 'gateway/invocation-unavailable', 'gateway/endpoint-not-found'].includes(error.code ?? '')
}
function decode(reply: Reply): BoardSnapshot {
  if (!reply.ok) throw asError(reply.error)
  return snapshotSchema.parse(reply.value)
}

interface Entry {
  state: BoardState
  listeners: Set<() => void>
  lastRead: number
  viewing: number
  generation: number
  watching: boolean
  watch?: Watch | undefined
  teamId?: string | undefined
}

export function createBoardAdapter(mount: Mount | undefined) {
  const entries = new Map<string, Entry>()
  const readCursors = new Map<string, { teamId?: string | undefined; seq: number }>()
  let closed = false, mounting: ReturnType<Mount> | undefined
  const get = (id: string): Entry => {
    const existing = entries.get(id)
    if (existing) return existing
    const cursor = readCursors.get(id)
    const entry: Entry = {
      state: INITIAL, listeners: new Set(), viewing: 0, lastRead: cursor?.seq ?? 0,
      teamId: cursor?.teamId, generation: 0, watching: false,
    }
    entries.set(id, entry)
    return entry
  }
  function set(entry: Entry, state: BoardState) {
    entry.state = state
    for (const listener of entry.listeners) listener()
  }
  function emit(entry: Entry, snapshot: BoardSnapshot) {
    const current = entry.state.snapshot
    if (snapshot.isTeam && current?.isTeam && snapshot.teamId === current.teamId
      && (snapshot.latestBoardSeq < current.latestBoardSeq || snapshot.overview.revision < current.overview.revision)) return
    if (snapshot.teamId && snapshot.teamId !== entry.teamId) {
      entry.teamId = snapshot.teamId
      entry.lastRead = 0
    }
    if (snapshot.isTeam && entry.viewing) entry.lastRead = snapshot.latestBoardSeq
    set(entry, { status: 'ready', snapshot, lastError: null,
      unreadCount: snapshot.isTeam ? Math.max(0, snapshot.latestBoardSeq - entry.lastRead) : 0 })
  }
  function fail(entry: Entry, cause: unknown) {
    const lastError = asError(cause)
    set(entry, { ...entry.state, status: isUnavailable(lastError) ? 'unavailable' : 'error', lastError })
  }
  async function service() {
    if (closed || !mount) throw unavailable()
    mounting ??= Promise.resolve().then(() => mount(remoteContribution)).catch(error => { mounting = undefined; throw error })
    const { api } = await mounting
    if (closed) throw unavailable()
    return api
  }
  function stop(entry: Entry) {
    ++entry.generation
    entry.watching = false
    const watch = entry.watch
    entry.watch = undefined
    watch?.dispose()
  }
  function start(id: string, entry: Entry) {
    if (closed || entry.watching || !entry.listeners.size) return
    const generation = ++entry.generation
    const live = () => generation === entry.generation && !closed
    entry.watching = true
    set(entry, { ...entry.state, status: 'loading', lastError: null })
    void (async () => {
      let watch: Watch | undefined, first = true
      try {
        const api = await service()
        if (!live()) return
        watch = entry.watch = api.watch({ sessionId: id })
        for await (const frame of watch) {
          if (!live()) return
          const snapshot = snapshotSchema.parse(frame)
          if (first && snapshot.isTeam && entry.state.status === 'loading') {
            // A new generation is authoritative even if its Host restored older state.
            entry.state = { ...entry.state, snapshot: null }
            entry.lastRead = Math.min(entry.lastRead, snapshot.latestBoardSeq)
          }
          first = false
          emit(entry, snapshot)
        }
        if (live()) throw new Error('Team Board live stream ended. Refresh to reconnect.')
      } catch (error) {
        if (live()) fail(entry, error)
      } finally {
        if (live()) {
          entry.watching = false
          entry.watch = undefined
          watch?.dispose()
        }
      }
    })()
  }
  async function refresh(id: string) {
    const entry = entries.get(id)
    const generation = entry?.generation
    const previous = entry?.state.snapshot
    try {
      const snapshot = decode(await (await service()).snapshot({ sessionId: id }))
      if (entry && !closed && entry.generation === generation) {
        if (entry.state.snapshot === previous || newer(snapshot, entry.state.snapshot)) emit(entry, snapshot)
        if (!entry.watching) start(id, entry)
      }
    } catch (error) {
      if (entry && !closed && entry.generation === generation && !entry.watching) fail(entry, error)
    }
  }
  function markRead(id: string) {
    const entry = entries.get(id)
    if (!entry?.state.snapshot?.isTeam) return
    entry.lastRead = entry.state.snapshot.latestBoardSeq
    if (entry.state.unreadCount) set(entry, { ...entry.state, unreadCount: 0 })
  }
  async function mutate(id: string, request: (api: BoardRemote) => Promise<Reply>) {
    const entry = entries.get(id), generation = entry?.generation, previous = entry?.state.snapshot
    try {
      const snapshot = decode(await request(await service()))
      if (entry && !closed && entry.generation === generation
        && (entry.state.snapshot === previous || newer(snapshot, entry.state.snapshot))) emit(entry, snapshot)
      return snapshot
    } catch (cause) {
      const error = asError(cause)
      if (!closed && error.code === CONFLICT) await refresh(id)
      throw error
    }
  }
  return {
    getSnapshot: (id: string) => entries.get(id)?.state ?? INITIAL,
    subscribe(id: string, listener: () => void) {
      if (closed) return () => {}
      const entry = get(id)
      entry.listeners.add(listener)
      if (entry.listeners.size === 1) start(id, entry)
      return () => {
        entry.listeners.delete(listener)
        if (entry.listeners.size || entries.get(id) !== entry) return
        stop(entry)
        entries.delete(id)
        if (!entry.teamId) return
        readCursors.delete(id)
        readCursors.set(id, { teamId: entry.teamId, seq: entry.lastRead })
        if (readCursors.size > 128) readCursors.delete(readCursors.keys().next().value!)
      }
    },
    setDiscussionVisible(id: string) {
      const entry = get(id)
      ++entry.viewing
      markRead(id)
      return () => { --entry.viewing }
    },
    markRead, refresh,
    async readImage(sessionId: string, imageId: string) {
      const api = await service()
      const reply = await api.readImage({ sessionId, imageId })
      if (!reply.ok) throw asError(reply.error)
      const image = imageDataSchema.parse(reply.value)
      if (image.id !== imageId) throw new Error('Board image ID does not match its request')
      return image
    },
    postUserMessage: (id: string, req: PostRequest) => mutate(id, api => api.postUserMessage({ ...req, sessionId: id })),
    updateOverview: (id: string, req: OverviewRequest) => mutate(id, api => api.updateOverview({ ...req, sessionId: id })),
    interruptMember: (id: string, target: string) => mutate(id, api => api.interruptMember({ sessionId: id, target })),
    sessionChanged(id: string, teamEnabled?: boolean) {
      const entry = entries.get(id)
      if (!entry) return
      if (teamEnabled !== undefined) {
        if (!entry.watching) start(id, entry)
        else if (entry.state.snapshot?.isTeam !== teamEnabled) void refresh(id)
        return
      }
      if (entry.state.snapshot?.isTeam === false && !entry.watching) start(id, entry)
    },
    reset() {
      for (const [id, entry] of entries) { stop(entry); start(id, entry) }
    },
    async dispose() {
      closed = true
      for (const entry of entries.values()) stop(entry)
      entries.clear()
      readCursors.clear()
      const mounted = await mounting?.catch(() => undefined)
      await mounted?.dispose()
    },
  }
}

export type BoardAdapter = ReturnType<typeof createBoardAdapter>
// Each visible pane owns one cache shared by its overview, posts, and lightbox.
export function createBoardImageCache(adapter: BoardAdapter, sessionId: string, scopeId: string) {
  const urls = new Map<string, string>()
  const pending = new Map<string, Promise<string>>()
  const capacity = 64
  return {
    load(imageId: string): Promise<string> {
      const key = JSON.stringify([scopeId, imageId])
      const hit = urls.get(key)
      if (hit) {
        urls.delete(key)
        urls.set(key, hit)
        return Promise.resolve(hit)
      }
      const inFlight = pending.get(key)
      if (inFlight) return inFlight
      const request = adapter.readImage(sessionId, imageId).then(image => {
        if (pending.get(key) !== request) throw new DOMException('Board image view closed', 'AbortError')
        const bytes = Uint8Array.from(atob(image.dataBase64), char => char.charCodeAt(0))
        if (!bytes.length || bytes.length !== image.bytes) throw new Error('Invalid Board image byte count')
        const url = URL.createObjectURL(new Blob([bytes], { type: image.mediaType }))
        urls.set(key, url)
        if (urls.size > capacity) {
          const first = urls.keys().next().value!
          URL.revokeObjectURL(urls.get(first)!)
          urls.delete(first)
        }
        return url
      }).finally(() => {
        if (pending.get(key) === request) pending.delete(key)
      })
      pending.set(key, request)
      return request
    },
    clear() {
      pending.clear()
      for (const url of urls.values()) URL.revokeObjectURL(url)
      urls.clear()
    },
  }
}

export function useBoardState(adapter: BoardAdapter, sessionId: string): BoardState {
  const subscribe = useCallback((listener: () => void) => adapter.subscribe(sessionId, listener), [adapter, sessionId])
  const snapshot = useCallback(() => adapter.getSnapshot(sessionId), [adapter, sessionId])
  return useSyncExternalStore(subscribe, snapshot)
}
