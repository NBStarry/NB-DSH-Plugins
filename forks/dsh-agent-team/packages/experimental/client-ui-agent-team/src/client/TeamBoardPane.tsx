import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { createBoardImageCache, useBoardState, type BoardAdapter, type BoardImageRef, type BoardSnapshot, type BoardVisualSnapshot } from './board-adapter.ts'
import type { TeamKey } from './locales.ts'
import css from './TeamBoardPane.module.css'

type Translate = (key: TeamKey, args?: Record<string, string | number>) => string
type BoardProps = { adapter: BoardAdapter; sessionId: Parameters<typeof useBoardState>[1]; t: Translate }
type PaneProps = BoardProps & {
  openTeammate: (leadId: NonNullable<BoardSnapshot['leadSessionId']>, memberId: BoardSnapshot['members'][number]['id']) => void | Promise<void>
  visible?: boolean
}
type ViewProps = PaneProps & { snapshot: BoardSnapshot; writable: boolean }
type Post = BoardSnapshot['posts'][number]
type Member = BoardSnapshot['members'][number]
type Overview = BoardSnapshot['overview']
type GalleryImage = BoardImageRef & { author: string; time: string; group?: string }
type OpenGallery = (images: readonly GalleryImage[], index: number, trigger: HTMLButtonElement) => void
type ImageCache = ReturnType<typeof createBoardImageCache>
type ImageGalleryProps = { cache: ImageCache; openGallery: OpenGallery }
type OverviewDraft = { base: Pick<Overview, 'title' | 'goal' | 'revision'>; title: string; goal: string }

const taskStatuses = ['in_progress', 'pending', 'completed'] as const
const postKinds = ['brief', 'update', 'discussion', 'decision', 'user'] as const
const messageLimit = 16000
const bottomDistance = 64

// Same whole-handle rules as the Host, including its handling of unknown targets.
const mentionPattern = /(?<![\w@.+-])@([a-z0-9]+(?:-[a-z0-9]+)*)(?![\w@-])/gu
const isReachable = (member: Member) => member.status === 'running' || member.status === 'inactive'
const memberActivity = (snapshot: BoardSnapshot, member: Member) =>
  Object.hasOwn(snapshot.activity, member.id) ? snapshot.activity[member.id] : undefined
const isRunning = (snapshot: BoardSnapshot, member: Member) =>
  isReachable(member) && (member.status === 'running' || memberActivity(snapshot, member)?.running === true)
const isRevisionConflict = (error: unknown) => (error as { code?: string } | null)?.code === 'team-board/revision-conflict'
const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error)
const handles = (names: readonly string[]) => names.map(name => `@${name}`).join(', ')

function expectedRecipients(text: string, members: readonly Member[], announceOnly: boolean): string[] {
  if (announceOnly || !text.trim()) return []
  const reachable = members.filter(isReachable).map(member => member.name)
  const mentions = new Set(Array.from(text.matchAll(mentionPattern), match => match[1]).filter(name => name.length <= 64))
  if (!mentions.size) mentions.add('lead')
  return reachable.filter(name => mentions.has('all') || mentions.has(name))
}

function Time({ value }: { value: string }) {
  return <time className={css.muted} dateTime={value} title={value}>{new Date(value).toLocaleString()}</time>
}

function authorLabel(name: string, t: Translate) {
  return name === 'user' ? t('board.user') : `@${name}`
}

function entryBadge(snapshot: BoardSnapshot | null, unreadCount: number, t: Translate) {
  if (!snapshot?.isTeam) return null
  if (unreadCount > 0) return { count: unreadCount, label: t('board.unread', { count: unreadCount }) }
  const count = snapshot.members.filter(member => isRunning(snapshot, member)).length
  return count ? { count, label: t('board.runningCount', { count }) } : null
}

/** Title slot content; the entry remains available for non-Team conversations. */
export function TeamBoardTitle({ adapter, sessionId, t }: BoardProps) {
  const { snapshot, unreadCount } = useBoardState(adapter, sessionId)
  const badge = entryBadge(snapshot, unreadCount, t)
  return <span className={css.title}>
    {t('board.title')}
    {badge && <span className={css.badge} title={badge.label}>{badge.count}</span>}
  </span>
}

/** Session action that opens the Team Board workbench tab. */
export function TeamBoardShortcut({ adapter, sessionId, t, onOpen }: BoardProps & { onOpen: () => void }) {
  const { snapshot, unreadCount } = useBoardState(adapter, sessionId)
  const title = t('board.title')
  const badge = entryBadge(snapshot, unreadCount, t)
  return <button type="button" className={css.shortcut} title={t('board.guideDesc')} onClick={onOpen}
    aria-label={badge ? `${title} · ${badge.label}` : title}>
    {title}
    {badge && <span className={css.badge} aria-hidden="true">{badge.count}</span>}
  </button>
}

/** Show the current session's team, retaining a stale snapshot in read-only mode. */
export function TeamBoardPane({ adapter, sessionId, visible = true, t, openTeammate }: PaneProps) {
  const { snapshot, status, lastError, unreadCount } = useBoardState(adapter, sessionId)
  return <section className={css.root} aria-label={t('board.title')} hidden={!visible}>
    <header className={css.header}>
      <h2>{t('board.title')}</h2>
      <button type="button" disabled={status === 'loading'} onClick={() => { void adapter.refresh(sessionId) }}>{t('board.refresh')}</button>
    </header>
    {status === 'loading' && <p className={css.notice} role="status">{t('board.loading')}</p>}
    {status === 'error' && <p className={css.errorNotice} role="alert">{t('board.error', { message: lastError?.message ?? t('board.unavailable') })}</p>}
    {status === 'unavailable' && <p className={css.notice} role="status">{t('board.unavailable')}</p>}
    {snapshot && (snapshot.isTeam
      ? <TeamViews key={JSON.stringify([sessionId, snapshot.teamId])} {...{ adapter, sessionId, t, openTeammate, visible, snapshot, unreadCount }}
          writable={status === 'ready' && snapshot.writable} />
      : status === 'ready' && <div className={css.empty}>
          <strong>{t('board.nonTeam')}</strong>
          <p>{t('board.nonTeamGuide')}</p>
        </div>)}
  </section>
}

function TeamViews(props: ViewProps & { unreadCount: number }) {
  const { t, snapshot, writable, visible, adapter, sessionId, unreadCount } = props
  const [discussion, setDiscussion] = useState(false)
  const [message, setMessage] = useState('')
  const [mentionFocus, setMentionFocus] = useState(0)
  const visibleDiscussion = visible && discussion
  const cache = useMemo(() => createBoardImageCache(adapter, sessionId, snapshot.teamId ?? sessionId), [adapter, sessionId, snapshot.teamId])
  const [gallery, setGallery] = useState<Parameters<OpenGallery> | null>(null)
  const openGallery: OpenGallery = (...args) => setGallery(args)
  useLayoutEffect(() => {
    if (!visible) setGallery(null)
    return () => cache.clear()
  }, [cache, visible])
  const tasks = activeTasks(snapshot)
  const done = tasks.filter(task => task.status === 'completed').length
  useEffect(() => {
    if (!visibleDiscussion) return
    const cleanup = adapter.setDiscussionVisible(sessionId)
    void adapter.markRead(sessionId)
    return cleanup
  }, [adapter, sessionId, visibleDiscussion])

  function mentionMember(name: string) {
    if (!writable) return
    const suffix = `@${name} `
    setMessage(current => {
      const separator = current && !/\s$/u.test(current) ? '\n' : ''
      const next = current + separator + suffix
      return next.length <= messageLimit ? next : current
    })
    setMentionFocus(count => count + 1)
    setDiscussion(true)
  }

  return <>
    <div className={css.toolbar} role="group" aria-label={t('board.title')}>
      <button type="button" aria-pressed={!discussion} onClick={() => setDiscussion(false)}>
        {t('board.overview')}
        {tasks.length > 0 && <span className={css.badge} aria-hidden="true" title={t('board.tasksDone', { done, total: tasks.length })}>
          {done}/{tasks.length}
        </span>}
      </button>
      <button type="button" aria-pressed={discussion} onClick={() => setDiscussion(true)}>
        {t('board.discussion')}
        {!discussion && unreadCount > 0 && <span className={css.badge} aria-hidden="true" title={t('board.unread', { count: unreadCount })}>{unreadCount}</span>}
      </button>
    </div>
    {!snapshot.writable && <p className={css.notice} role="status">{t('board.readOnly')}</p>}
    <div className={css.overview} hidden={discussion}>
      <OverviewEditor {...props} />
      <VisualProgress snapshot={snapshot} t={t} cache={cache} openGallery={openGallery} active={Boolean(visible && !discussion)} />
      <TeamProgress {...{ snapshot, t }} />
      <NativeTasks {...{ snapshot, t }} />
      <section className={css.section}>
        <h3>{t('roster')}</h3>
        <div className={css.grid}>
          {snapshot.members.map(member => <MemberCard key={member.id} {...props} {...{ member, mentionMember }} />)}
        </div>
      </section>
      <section className={css.section}>
        <h3>{t('board.milestones')}</h3>
        {snapshot.overview.milestones.length === 0 && <p className={css.muted}>{t('board.noMilestones')}</p>}
        <ol className={css.list}>
          {[...snapshot.overview.milestones].sort((a, b) => b.seq - a.seq).map(milestone => <li key={milestone.seq} className={css.card}>
            <div className={css.row}>
              <strong>{authorLabel(milestone.author, t)}</strong>
              {milestone.groupId && <span className={css.badge}>
                {snapshot.overview.groups.find(group => group.id === milestone.groupId)?.title || milestone.groupId}
              </span>}
              <Time value={milestone.time} />
            </div>
            <p className={css.text}>{milestone.text}</p>
          </li>)}
        </ol>
      </section>
    </div>
    <Discussion {...props} shown={discussion} active={Boolean(visibleDiscussion)} {...{ message, setMessage, mentionFocus, cache, openGallery }} />
    {visible && gallery && <ImageLightbox images={gallery[0]} initialIndex={gallery[1]} trigger={gallery[2]} cache={cache} t={t} close={() => setGallery(null)} />}
  </>
}

function OverviewEditor({ snapshot, adapter, sessionId, t, writable }: ViewProps) {
  const { overview } = snapshot
  const [draft, setDraft] = useState<OverviewDraft | null>(null)
  const [saving, setSaving] = useState(false)
  const [conflict, setConflict] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const saveLock = useRef(false)
  const titleInput = useRef<HTMLInputElement>(null)
  const editButton = useRef<HTMLButtonElement>(null)
  const titleChanged = draft !== null && draft.title !== draft.base.title
  const goalChanged = draft !== null && draft.goal !== draft.base.goal

  async function save() {
    if (!draft || saveLock.current || !writable || conflict || (!titleChanged && !goalChanged)) return
    saveLock.current = true
    setSaving(true)
    setError(null)
    try {
      await adapter.updateOverview(sessionId, {
        expectedRevision: draft.base.revision,
        ...(titleChanged ? { title: draft.title } : {}),
        ...(goalChanged ? { goal: draft.goal } : {}),
      })
      setDraft(null)
    } catch (cause) {
      if (isRevisionConflict(cause)) setConflict(true)
      else setError(errorMessage(cause))
    } finally {
      saveLock.current = false
      setSaving(false)
    }
  }

  function rebase() {
    if (!draft || !conflict || !writable || saving || overview.revision === draft.base.revision) return
    setDraft({ base: overview, title: titleChanged ? draft.title : overview.title, goal: goalChanged ? draft.goal : overview.goal })
    setConflict(false)
  }

  const editing = draft !== null
  useLayoutEffect(() => {
    if (editing) titleInput.current?.focus()
  }, [editing])
  const headingId = useId()
  return <section className={css.hero} aria-labelledby={headingId}>
    <div className={css.cardHeader}>
      <h3 id={headingId}>{t('board.goal')}</h3>
      {!draft && <button type="button" ref={editButton} disabled={!writable} onClick={() => {
        setError(null)
        setConflict(false)
        setDraft({ base: overview, title: overview.title, goal: overview.goal })
      }}>{t('board.edit')}</button>}
    </div>
    {(!draft || conflict) && <div className={css.published}>
      {conflict && <h4>{t('board.published')}</h4>}
      {overview.title && <strong>{overview.title}</strong>}
      <p className={css.text}>{overview.goal || t('board.noGoal')}</p>
      {overview.updatedAt && <Time value={overview.updatedAt} />}
    </div>}
    {draft && <form className={css.section} onSubmit={event => { event.preventDefault(); void save() }}>
      <label className={css.field}>
        {t('board.teamTitle')}
        <input ref={titleInput} value={draft.title} maxLength={120} disabled={!writable || saving}
          onChange={event => setDraft({ ...draft, title: event.target.value })} />
      </label>
      <label className={css.field}>
        {t('board.goal')}
        <textarea rows={4} value={draft.goal} maxLength={2000} disabled={!writable || saving}
          onChange={event => setDraft({ ...draft, goal: event.target.value })} />
      </label>
      {conflict && <p className={css.error} role="alert">{t('board.conflict')}</p>}
      {error && <p className={css.error} role="alert">{t('board.saveError', { message: error })}</p>}
      <div className={css.row}>
        {conflict && <button type="button" onClick={rebase} disabled={!writable || saving || overview.revision === draft.base.revision}>
          {t('board.useLatestRevision')}
        </button>}
        <button type="submit" className={css.primary} disabled={!writable || saving || conflict || (!titleChanged && !goalChanged)}>
          {t(saving ? 'board.saving' : 'board.save')}
        </button>
        <button type="button" disabled={saving} onClick={() => {
          setDraft(null)
          setConflict(false)
          requestAnimationFrame(() => editButton.current?.focus())
        }}>{t('board.cancel')}</button>
      </div>
    </form>}
  </section>
}

function imageLabel(image: BoardImageRef) {
  return image.caption || image.filename
}

function BoardImage({ image, cache, t, active, lazy = false }: {
  image: BoardImageRef; cache: ImageCache; t: Translate; active: boolean; lazy?: boolean
}) {
  const node = useRef<HTMLSpanElement>(null)
  const [result, setResult] = useState<{ id: string; url?: string } | null>(null)
  const url = result?.id === image.id ? result.url : undefined
  useEffect(() => {
    if (!active) {
      setResult(null)
      return
    }
    let current = true
    let observer: IntersectionObserver | undefined
    let inView = false
    const load = () => {
      void cache.load(image.id).then(
        url => { if (current && inView) setResult({ id: image.id, url }) },
        () => { if (current && inView) setResult({ id: image.id }) },
      )
    }
    if (lazy && typeof IntersectionObserver !== 'undefined' && node.current) {
      observer = new IntersectionObserver(entries => {
        const next = entries.at(-1)?.isIntersecting ?? false
        if (!current || next === inView) return
        inView = next
        if (inView) load()
        else setResult(null)
      })
      observer.observe(node.current)
    } else {
      inView = true
      load()
    }
    return () => { current = false; observer?.disconnect() }
  }, [active, cache, image.id, lazy])

  return <span ref={node} className={css.imageSurface}>
    {active && url ? <img src={url} alt={imageLabel(image)} decoding="async"
      onError={() => setResult({ id: image.id })} />
      : <span className={css.imageStatus}>{t(active && result?.id === image.id ? 'board.imageUnavailable' : 'board.imageLoading')}</span>}
  </span>
}

function VisualProgress({ snapshot, active, cache, openGallery, t }: ImageGalleryProps & {
  snapshot: BoardSnapshot; active: boolean; t: Translate
}) {
  const heading = useId()
  const [selected, setSelected] = useState<string | null>(null)
  const images = [...(snapshot.overview.snapshots ?? [])].sort((a, b) => b.seq - a.seq).map((image: BoardVisualSnapshot) => ({
    ...image, group: image.groupId ? snapshot.overview.groups.find(group => group.id === image.groupId)?.title || image.groupId : undefined,
  }))
  const index = Math.max(0, images.findIndex(image => image.id === selected))
  const image = images[index]
  return <section className={css.section} aria-labelledby={heading}>
    <h3 id={heading}>{t('board.visualProgress')}</h3>
    {!image ? <p className={css.muted}>{t('board.noVisualProgress')}</p> : <div className={css.card}>
      <button type="button" className={css.imageMain} aria-label={t('board.openImage', { label: imageLabel(image) })}
        onClick={event => openGallery(images, index, event.currentTarget)}>
        <BoardImage key={image.id} {...{ image, cache, t, active }} />
      </button>
      <ImageDetails {...{ image, index, t }} total={images.length} />
      {images.length > 1 && <div className={css.imageStrip} role="group" aria-label={t('board.chooseSnapshot')}>
        {images.map(item => <button type="button" key={item.id} className={css.imageThumb}
          aria-label={t('board.selectImage', { label: imageLabel(item) })} aria-pressed={item.id === image.id}
          onClick={() => setSelected(item.id)}>
          <BoardImage image={item} {...{ cache, t, active }} lazy />
        </button>)}
      </div>}
    </div>}
  </section>
}

function ImageDetails({ image, index, total, t }: { image: GalleryImage; index: number; total: number; t: Translate }) {
  return <div className={css.imageDetails}>
    <p className={css.text}>{imageLabel(image)}</p>
    <div className={css.row}>
      <strong>{authorLabel(image.author, t)}</strong>
      {image.group && <span className={css.badge}>{image.group}</span>}
      <Time value={image.time} />
      <span className={css.muted} aria-live="polite">{t('board.imagePosition', { index: index + 1, total })}</span>
    </div>
  </div>
}

function ImageLightbox({ images, initialIndex, trigger, cache, t, close }: {
  images: readonly GalleryImage[]; initialIndex: number; trigger: HTMLButtonElement; cache: ImageCache; t: Translate; close: () => void
}) {
  const [index, setIndex] = useState(initialIndex)
  const dialog = useRef<HTMLDialogElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const heading = useId()
  const image = images[index]
  const move = (step: number) => setIndex(value => Math.min(images.length - 1, Math.max(0, value + step)))
  useLayoutEffect(() => {
    const element = dialog.current
    if (!element) return
    element.showModal()
    closeButton.current?.focus()
    return () => {
      if (element.open) element.close()
      if (trigger.isConnected) trigger.focus()
    }
  }, [trigger])

  return <dialog className={css.lightbox} aria-labelledby={heading} ref={dialog}
    onCancel={event => { event.preventDefault(); close() }}
    onClick={event => { if (event.target === event.currentTarget) close() }}
    onKeyDown={event => {
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault()
        move(event.key === 'ArrowLeft' ? -1 : 1)
      }
    }}>
    <div className={css.lightboxInner}>
      <header className={css.cardHeader}>
        <h3 id={heading}>{t('board.imageViewer')}</h3>
        <button type="button" ref={closeButton} onClick={close}>{t('board.closeImage')}</button>
      </header>
      <BoardImage key={image.id} {...{ image, cache, t }} active />
      <footer className={css.cardHeader}>
        <ImageDetails {...{ image, index, t }} total={images.length} />
        {images.length > 1 && <div className={css.row}>
          <button type="button" disabled={index === 0} onClick={() => move(-1)}>{t('board.previousImage')}</button>
          <button type="button" disabled={index === images.length - 1} onClick={() => move(1)}>{t('board.nextImage')}</button>
        </div>}
      </footer>
    </div>
  </dialog>
}

function Progress({ label, done, total }: { label: string; done: number; total: number }) {
  return <div className={css.field}>
    <span>{label}</span>
    <progress aria-label={label} max={Math.max(1, total)} value={done} />
  </div>
}

function TeamProgress({ snapshot, t }: Pick<ViewProps, 'snapshot' | 't'>) {
  const { overview: { groups } } = snapshot
  const tasks = activeTasks(snapshot)
  const doneGroups = groups.filter(group => group.status === 'done').length
  const doneTasks = tasks.filter(task => task.status === 'completed').length
  return <>
    <section className={css.section}>
      <h3>{t('board.progress')}</h3>
      <div className={css.progress}>
        {groups.length > 0 && <Progress label={t('board.groupsDone', { done: doneGroups, total: groups.length })} done={doneGroups} total={groups.length} />}
        {tasks.length > 0 && <Progress label={t('board.tasksDone', { done: doneTasks, total: tasks.length })} done={doneTasks} total={tasks.length} />}
        {groups.length === 0 && tasks.length === 0 && <p className={css.muted}>{t('board.groupsDone', { done: 0, total: 0 })} · {t('board.tasksDone', { done: 0, total: 0 })}</p>}
      </div>
    </section>
    <section className={css.section}>
      <h3>{t('board.groups')}</h3>
      {groups.length === 0 && <p className={css.muted}>{t('board.noGroups')}</p>}
      <div className={css.grid}>
        {groups.map(group => <article key={group.id} className={css.card}>
          <header className={css.cardHeader}>
            <h4>{group.title || group.id}</h4>
            <span className={css.badge} data-tone={group.status === 'blocked' ? 'warn' : group.status === 'done' ? 'success' : undefined}>
              {t(`board.groupStatus.${group.status}`)}
            </span>
          </header>
          {group.summary && <p className={css.text}>{group.summary}</p>}
          {group.owners.length > 0 && <p className={css.muted}>{t('owner')}: {handles(group.owners)}</p>}
          <Time value={group.updatedAt} />
        </article>)}
      </div>
    </section>
  </>
}

function activeTasks(snapshot: BoardSnapshot) {
  return snapshot.tasks.filter(task => !task.archived && task.status !== 'deleted')
}

function NativeTasks({ snapshot, t }: Pick<ViewProps, 'snapshot' | 't'>) {
  const [status, setStatus] = useState('')
  const tasks = activeTasks(snapshot)
  const matching = tasks.filter(task => !status || status === task.status)
  return <section className={css.section}>
    <header className={css.cardHeader}>
      <h3>{t('tasks')}</h3>
      <label className={css.row}>
        {t('board.taskFilter')}
        <select value={status} onChange={event => setStatus(event.target.value)}>
          <option value="">{t('board.all')}</option>
          {taskStatuses.map(value => <option key={value} value={value}>{t(`status.${value}`)}</option>)}
        </select>
      </label>
    </header>
    {matching.length === 0 && <p className={css.muted}>{t(tasks.length ? 'board.noMatchingTasks' : 'empty')}</p>}
    <ul className={css.list}>
      {matching.map(task => task.status !== 'deleted' && <li key={task.id} className={css.card}>
        <div className={css.cardHeader}>
          <strong>{task.subject}</strong>
          <span className={css.badge} data-tone={task.status === 'completed' ? 'success' : undefined}>{t(`status.${task.status}`)}</span>
        </div>
        {task.description && <p className={css.text}>{task.description}</p>}
        <div className={css.row}>
          <span className={css.muted}>{task.id} · {t('owner')}: {task.ownerName ? `@${task.ownerName}` : t('unowned')}</span>
          {task.status === 'pending' && <span className={css.badge} data-tone={task.ready ? 'success' : 'warn'}>{t(task.ready ? 'ready' : 'blocked')}</span>}
        </div>
        {task.blockedBy.length > 0 && <p className={css.muted}>{t('blockedBy')}: {task.blockedBy.join(', ')}</p>}
      </li>)}
    </ul>
  </section>
}

function MemberCard({ member, snapshot, adapter, sessionId, t, openTeammate, writable, mentionMember }: ViewProps & {
  member: Member; mentionMember: (name: string) => void
}) {
  const [interrupting, setInterrupting] = useState(false)
  const [error, setError] = useState<{ key: 'board.openError' | 'board.interruptError'; message: string } | null>(null)
  const interruptLock = useRef(false)
  const activity = memberActivity(snapshot, member)
  const reachable = isReachable(member)
  const running = isRunning(snapshot, member)
  const approval = activity?.waitingApproval === true
  const status = approval ? 'board.approval' : running ? 'memberStatus.running' : `memberStatus.${member.status}` as const
  const leadId = snapshot.leadSessionId
  const canOpen = Boolean(leadId && reachable)

  async function open() {
    if (!leadId || !canOpen) return
    setError(null)
    try { await openTeammate(leadId, member.id) }
    catch (cause) { setError({ key: 'board.openError', message: errorMessage(cause) }) }
  }

  async function interrupt() {
    if (!writable || !running || member.role !== 'teammate' || interruptLock.current) return
    interruptLock.current = true
    setInterrupting(true)
    setError(null)
    try { await adapter.interruptMember(sessionId, member.name) }
    catch (cause) { setError({ key: 'board.interruptError', message: errorMessage(cause) }) }
    finally { interruptLock.current = false; setInterrupting(false) }
  }

  return <article className={css.card} aria-label={`@${member.name}`}>
    <header className={css.cardHeader}>
      <h4>@{member.name}</h4>
      <span className={css.badge} data-tone={approval ? 'warn' : running ? 'success' : undefined}>{t(status)}</span>
    </header>
    <p className={css.muted}>{t(`board.role.${member.role}`)} · {t('model')}: {member.model ?? t('board.notSpecified')}</p>
    <p className={css.text}>{t('board.responsibility')}: {member.description || t('board.notSpecified')}</p>
    {activity?.pendingTool && <p className={css.muted}>{t('board.pendingTool')}: <code>{activity.pendingTool}</code></p>}
    <p className={css.muted}>{activity?.lastActivityText ? `${t('board.lastActivity')}: ${activity.lastActivityText}` : t('board.noActivity')}
      {activity?.updatedAt && <> · <Time value={activity.updatedAt} /></>}
    </p>
    {error && <p className={css.error} role="alert">{t(error.key, { message: error.message })}</p>}
    <div className={css.row}>
      <button type="button" disabled={!canOpen} onClick={() => { void open() }}>{t('open')}</button>
      <button type="button" disabled={!writable || !reachable} onClick={() => mentionMember(member.name)}>{t('board.mention')}</button>
      {member.role === 'teammate' && (running || interrupting) &&
        <button type="button" className={css.danger} disabled={!writable || !running || interrupting} onClick={() => { void interrupt() }}>
          {t(interrupting ? 'board.interrupting' : 'board.interrupt')}
        </button>}
    </div>
  </article>
}

function highlightMentions(text: string) {
  return text.split(/((?<![\w@.+-])@[a-z0-9]+(?:-[a-z0-9]+)*(?![\w@-]))/gu).map((part, index) =>
    index % 2 && part.length <= 65 ? <mark className={css.mention} key={index}>{part}</mark> : part)
}

const PostText = memo(function PostText({ text }: { text: string }) {
  // Scan fences once. Unclosed fences remain literal and code never becomes HTML.
  const blocks = []
  let cursor = 0
  let opening: RegExpMatchArray | undefined
  for (const fence of text.matchAll(/^```([^\r\n]*)\r?($|\n)/gmu)) {
    if (!opening) {
      opening = fence
    } else if (!fence[1].trim()) {
      const start = opening.index ?? 0
      const end = fence.index ?? text.length
      const preceding = text.slice(cursor, start)
      if (preceding) blocks.push(<span key={cursor}>{highlightMentions(preceding)}</span>)
      blocks.push(<pre key={'code-' + start}><code>{text.slice(start + opening[0].length, end)}</code></pre>)
      cursor = end + fence[0].length
      opening = undefined
    }
  }
  if (cursor < text.length) blocks.push(<span key={cursor}>{highlightMentions(text.slice(cursor))}</span>)
  return <div className={css.text}>{blocks}</div>
})

function PostCard({ post, t, cache, openGallery, active }: ImageGalleryProps & { post: Post; t: Translate; active: boolean }) {
  const images = post.images?.map(image => ({ ...image, author: post.author, time: post.time })) ?? []
  const targets = new Set([...post.mentions, ...post.deliveries.map(delivery => delivery.target)])
  return <article className={css.card}>
    <header className={css.cardHeader}>
      <div className={css.row}>
        <span className={css.muted}>#{post.seq}</span>
        <strong>{authorLabel(post.author, t)}</strong>
        <span className={css.badge}>{t(`board.kind.${post.kind}`)}</span>
      </div>
      <Time value={post.time} />
    </header>
    <PostText text={post.text} />
    {images.length > 0 && <div className={css.imageStrip} role="group" aria-label={t('board.postImages')}>
      {images.map((image, index) => <button type="button" key={image.id} className={css.imageThumb}
        aria-label={t('board.openImage', { label: imageLabel(image) })} onClick={event => openGallery(images, index, event.currentTarget)}>
        <BoardImage {...{ image, cache, t, active }} lazy />
      </button>)}
    </div>}
    {targets.size ? <div className={css.row} aria-label={t('board.recipients')}>
      {[...targets].map(target => {
        const delivery = post.deliveries.find(row => row.target === target)
        return <span className={css.badge} key={target} data-tone={delivery?.status === 'failed' ? 'warn' : undefined} title={delivery?.error}>
          @{target} · {t(`board.delivery.${delivery?.status ?? 'unconfirmed'}`)}
        </span>
      })}
    </div> : <p className={css.muted}>{t('board.delivery.none')}</p>}
  </article>
}

function Discussion({ shown, active, snapshot, t, sessionId, adapter, writable, message, setMessage, mentionFocus, cache, openGallery }: ViewProps & ImageGalleryProps & {
  shown: boolean; active: boolean; message: string; setMessage: Dispatch<SetStateAction<string>>; mentionFocus: number
}) {
  const [kind, setKind] = useState('')
  const [author, setAuthor] = useState('')
  const [announceOnly, setAnnounceOnly] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const sendLock = useRef(false)
  const textarea = useRef<HTMLTextAreaElement>(null)
  const focusHandled = useRef(0)
  const postsRegion = useRef<HTMLDivElement>(null)
  const nearBottom = useRef(true)
  const { posts, members } = snapshot
  const authors = [...new Set([...members.map(member => member.name), ...posts.map(post => post.author)])].sort()
  const matching = posts.filter(post => (!kind || post.kind === kind) && (!author || post.author === author)).sort((a, b) => a.seq - b.seq)
  const recipients = expectedRecipients(message, members, announceOnly)
  const chips = [...new Set(['all', 'lead', ...members.filter(isReachable).map(member => member.name)])]
  const canSend = writable && !sending && Boolean(message.trim()) && message.length <= messageLimit
  const hintId = useId()
  const wakeId = useId()

  useLayoutEffect(() => {
    const element = postsRegion.current
    if (active && element && nearBottom.current) element.scrollTop = element.scrollHeight
  }, [active, posts, kind, author])

  useLayoutEffect(() => {
    if (active && writable && !sending && focusHandled.current !== mentionFocus && textarea.current) {
      focusHandled.current = mentionFocus
      textarea.current.focus()
      textarea.current.setSelectionRange(textarea.current.value.length, textarea.current.value.length)
    }
  }, [active, mentionFocus, sending, writable])

  function insertMention(name: string) {
    const field = textarea.current
    if (!field || !writable || sending) return
    const start = field.selectionStart ?? message.length
    const end = field.selectionEnd ?? start
    const before = message.slice(0, start)
    const after = message.slice(end)
    const insertion = `${before && !/\s$/u.test(before) ? ' ' : ''}@${name}${/^\s/u.test(after) ? '' : ' '}`
    if (before.length + insertion.length + after.length > messageLimit) return
    field.setRangeText(insertion, start, end, 'end')
    setMessage(field.value)
    field.focus()
  }

  async function send() {
    if (!canSend || sendLock.current) return
    sendLock.current = true
    setSending(true)
    setError(null)
    try {
      await adapter.postUserMessage(sessionId, { message, notify: !announceOnly })
      setMessage(current => current === message ? '' : current)
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      sendLock.current = false
      setSending(false)
    }
  }

  return <div className={css.discussion} hidden={!shown}>
    <div className={css.filters}>
      <label className={css.row}>
        {t('board.postType')}
        <select value={kind} onChange={event => setKind(event.target.value)}>
          <option value="">{t('board.all')}</option>
          {postKinds.map(value => <option key={value} value={value}>{t(`board.kind.${value}`)}</option>)}
        </select>
      </label>
      <label className={css.row}>
        {t('board.author')}
        <select value={author} onChange={event => setAuthor(event.target.value)}>
          <option value="">{t('board.all')}</option>
          {author && !authors.includes(author) && <option value={author}>{authorLabel(author, t)}</option>}
          {authors.map(name => <option key={name} value={name}>{authorLabel(name, t)}</option>)}
        </select>
      </label>
    </div>
    <div className={css.posts} role="region" aria-label={t('board.posts')} tabIndex={0} ref={postsRegion}
      onScroll={event => {
        if (!active) return
        const { scrollHeight, scrollTop, clientHeight } = event.currentTarget
        nearBottom.current = scrollHeight - clientHeight - scrollTop <= bottomDistance
      }}>
      {matching.length === 0 && <p className={css.muted}>{t(posts.length ? 'board.noMatchingPosts' : 'board.noPosts')}</p>}
      <ol className={css.list}>
        {matching.map(post => <li key={post.id}><PostCard {...{ post, t, cache, openGallery, active }} /></li>)}
      </ol>
    </div>
    <form className={css.composer} onSubmit={event => { event.preventDefault(); void send() }}>
      <label className={css.field}>
        {t('board.message')}
        <textarea ref={textarea} rows={2} maxLength={messageLimit} value={message} disabled={!writable || sending} aria-describedby={`${wakeId} ${hintId}`}
          onChange={event => setMessage(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.repeat && !event.nativeEvent.isComposing) {
              event.preventDefault()
              void send()
            }
          }} />
      </label>
      <div className={css.row} role="group" aria-label={t('board.mentions')}>
        {chips.map(name => <button type="button" className={css.chip} key={name} disabled={!writable || sending} onClick={() => insertMention(name)}>@{name}</button>)}
      </div>
      {error && <p role="alert" className={css.error}>{t('board.sendError', { message: error })}</p>}
      <p id={wakeId} className={css.muted}>{recipients.length ? t('board.expectedWake', { members: handles(recipients) }) : t('board.noWake')}</p>
      <div className={css.cardHeader}>
        <label className={css.row}>
          <input type="checkbox" checked={announceOnly} disabled={!writable || sending} onChange={event => setAnnounceOnly(event.target.checked)} />
          {t('board.announceOnly')}
        </label>
        <div className={css.row}>
          <span id={hintId} className={css.muted}>{t('board.shortcutHint')}</span>
          <button className={css.primary} type="submit" disabled={!canSend} aria-keyshortcuts="Meta+Enter Control+Enter">{t(sending ? 'board.sending' : 'board.send')}</button>
        </div>
      </div>
    </form>
  </div>
}
