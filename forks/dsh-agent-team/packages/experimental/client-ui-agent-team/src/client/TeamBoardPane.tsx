import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react'
import { createBoardImageCache, useBoardState, type BoardAdapter, type BoardImageRef, type BoardSnapshot, type BoardVisualSnapshot } from './board-adapter.ts'
import type { TeamKey } from './locales.ts'
import css from './TeamBoardPane.module.css'

type Translate = (key: TeamKey, args?: Record<string, string | number>) => string
type BoardProps = { adapter: BoardAdapter; sessionId: Parameters<typeof useBoardState>[1]; t: Translate }
type PaneProps = BoardProps & {
  openTeammate: (
    leadId: NonNullable<BoardSnapshot['leadSessionId']>,
    memberId: BoardSnapshot['members'][number]['id'],
    parentId?: BoardSnapshot['members'][number]['parentId'],
  ) => void | Promise<void>
  visible?: boolean
}
type ViewProps = PaneProps & { snapshot: BoardSnapshot; writable: boolean }
type Post = BoardSnapshot['posts'][number]
type Member = BoardSnapshot['members'][number]
type Overview = BoardSnapshot['overview']
type GalleryImage = BoardImageRef & { author: string; time: string; group?: string | undefined }
type OpenGallery = (images: readonly GalleryImage[], index: number, trigger: HTMLButtonElement) => void
type ImageCache = ReturnType<typeof createBoardImageCache>
type ImageGalleryProps = { cache: ImageCache; openGallery: OpenGallery }
type OverviewDraft = { base: Pick<Overview, 'title' | 'goal' | 'revision'>; title: string; goal: string }

const taskStatuses = ['in_progress', 'pending', 'completed'] as const
const postKinds = ['brief', 'update', 'discussion', 'decision', 'user'] as const
const messageLimit = 16000
const bottomDistance = 64

// Same whole-handle rules as the Host, including nested slash-path targets and unknown targets.
const mentionPattern = /(?<![\w@.+-])@([a-z0-9]+(?:-[a-z0-9]+)*(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)*)(?![\w@/-])/gu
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
  const mentions = new Set(Array.from(text.matchAll(mentionPattern), match => match[1]).filter((name): name is string => typeof name === 'string' && name.length <= 128))
  if (!mentions.size) mentions.add('lead')
  return reachable.filter(name => mentions.has('all') || mentions.has(name))
}

function formatCompactTime(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  const sameYear = date.getFullYear() === new Date().getFullYear()
  return date.toLocaleString(undefined, sameYear
    ? { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }
    : { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
}

function Time({ value }: { value: string }) {
  const full = new Date(value)
  const title = Number.isNaN(full.getTime()) ? value : full.toLocaleString()
  return <time className={css.time} dateTime={value} title={title}>{formatCompactTime(value)}</time>
}

function authorLabel(name: string, t: Translate) {
  return name === 'user' ? t('board.user') : `@${name}`
}

function authorTone(name: string): 'user' | 'lead' | 'a' | 'b' | 'c' | 'd' {
  if (name === 'user') return 'user'
  if (name === 'lead') return 'lead'
  let hash = 0
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0
  return (['a', 'b', 'c', 'd'] as const)[hash % 4] ?? 'a'
}

function authorInitial(name: string, t: Translate) {
  const text = name === 'user' ? t('board.user') : name
  return (text.trim()[0] ?? '?').toUpperCase()
}

function entryBadge(snapshot: BoardSnapshot | null, unreadCount: number, t: Translate) {
  if (!snapshot?.isTeam) return null
  if (unreadCount > 0) return { count: unreadCount, label: t('board.unread', { count: unreadCount }), tone: 'info' as const }
  const count = snapshot.members.filter(member => isRunning(snapshot, member)).length
  return count ? { count, label: t('board.runningCount', { count }), tone: 'success' as const } : null
}

// Inline Lucide-style stroke icons (zero runtime dependencies).
function Icon({ size = 14, className, children }: { size?: number; className?: string | undefined; children: ReactNode }) {
  return <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {children}
  </svg>
}

function IconBoard({ size = 14 }: { size?: number }) {
  return <Icon size={size}>
    <rect x="3" y="3" width="18" height="18" rx="3" />
    <path d="M9 3v18" />
    <path d="M14 8h3" />
    <path d="M14 12h3" />
    <path d="M14 16h2" />
  </Icon>
}

function IconRefresh({ spinning = false }: { spinning?: boolean }) {
  return <Icon size={14} className={spinning ? css.spin : undefined}>
    <path d="M21 12a9 9 0 1 1-2.64-6.36" />
    <path d="M21 3v6h-6" />
  </Icon>
}

function IconOverview() {
  return <Icon size={13}>
    <rect x="3" y="3" width="7" height="7" rx="1.5" />
    <rect x="14" y="3" width="7" height="7" rx="1.5" />
    <rect x="3" y="14" width="7" height="7" rx="1.5" />
    <rect x="14" y="14" width="7" height="7" rx="1.5" />
  </Icon>
}

function IconDiscussion() {
  return <Icon size={13}>
    <path d="M21 15a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
  </Icon>
}

function IconTarget() {
  return <Icon size={14} className={css.accentIcon}>
    <circle cx="12" cy="12" r="9" />
    <circle cx="12" cy="12" r="5" />
    <circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none" />
  </Icon>
}

function IconEdit() {
  return <Icon size={12}>
    <path d="M12 20h9" />
    <path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z" />
  </Icon>
}

function IconImage() {
  return <Icon size={14} className={css.sectionIcon}>
    <rect x="3" y="3" width="18" height="18" rx="2.5" />
    <circle cx="8.5" cy="8.5" r="1.5" />
    <path d="m21 15-5-5L5 21" />
  </Icon>
}

function IconExpand() {
  return <Icon size={13}>
    <path d="M15 3h6v6" />
    <path d="M9 21H3v-6" />
    <path d="m21 3-7 7" />
    <path d="m3 21 7-7" />
  </Icon>
}

function IconClose() {
  return <Icon size={14}>
    <path d="M18 6 6 18" />
    <path d="m6 6 12 12" />
  </Icon>
}

function IconChevronLeft() {
  return <Icon size={14}><path d="m15 18-6-6 6-6" /></Icon>
}

function IconChevronRight() {
  return <Icon size={14}><path d="m9 18 6-6-6-6" /></Icon>
}

function IconChevronDown() {
  return <Icon size={12} className={css.selectChevron}><path d="m6 9 6 6 6-6" /></Icon>
}

function IconExternal() {
  return <Icon size={12}>
    <path d="M7 17 17 7" />
    <path d="M7 7h10v10" />
  </Icon>
}

function IconAt() {
  return <Icon size={12}>
    <circle cx="12" cy="12" r="4" />
    <path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8" />
  </Icon>
}

function IconStop() {
  return <Icon size={12}>
    <circle cx="12" cy="12" r="9" />
    <rect x="9" y="9" width="6" height="6" rx="1" fill="currentColor" stroke="none" />
  </Icon>
}

function IconTool() {
  return <Icon size={11}>
    <path d="m14.7 6.3 1 1-9.4 9.4a2 2 0 0 1-2.8-2.8l9.4-9.4 1 1" />
    <path d="M14.5 3.5a3.5 3.5 0 0 1 6 2.5 3.5 3.5 0 0 1-5 3.1" />
  </Icon>
}

function IconSend() {
  return <Icon size={12}>
    <path d="M12 19V5" />
    <path d="m5 12 7-7 7 7" />
  </Icon>
}

function IconFilter() {
  return <Icon size={13} className={css.sectionIcon}>
    <path d="M3 6h18" />
    <path d="M7 12h10" />
    <path d="M10 18h4" />
  </Icon>
}

function IconAlert() {
  return <Icon size={13} className={css.noticeIcon}>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 8v4" />
    <path d="M12 16h.01" />
  </Icon>
}

/** Title slot content; the entry remains available for non-Team conversations. */
export function TeamBoardTitle({ adapter, sessionId, t }: BoardProps) {
  const { snapshot, unreadCount } = useBoardState(adapter, sessionId)
  const badge = entryBadge(snapshot, unreadCount, t)
  return <span className={css.title}>
    {t('board.title')}
    {badge && <span className={css.tabBadge} data-tone={badge.tone} title={badge.label}>{badge.count}</span>}
  </span>
}

/** Session action that opens the Team Board workbench tab. */
export function TeamBoardShortcut({ adapter, sessionId, t, onOpen }: BoardProps & { onOpen: () => void }) {
  const { snapshot, unreadCount } = useBoardState(adapter, sessionId)
  const title = t('board.title')
  const badge = entryBadge(snapshot, unreadCount, t)
  return <button type="button" className={css.shortcut} title={t('board.guideDesc')} onClick={onOpen}
    aria-label={badge ? `${title} · ${badge.label}` : title}>
    <IconBoard size={14} />
    <span className={css.shortcutLabel}>{title}</span>
    {badge && <span className={css.shortcutBadge} data-tone={badge.tone} aria-hidden="true">{badge.count}</span>}
  </button>
}

/** Show the current session's team, retaining a stale snapshot in read-only mode. */
export function TeamBoardPane({ adapter, sessionId, visible = true, t, openTeammate }: PaneProps) {
  const { snapshot, status, lastError, unreadCount } = useBoardState(adapter, sessionId)
  const isTeam = Boolean(snapshot?.isTeam)
  const refreshButton = <button type="button" className={css.iconButton} disabled={status === 'loading'}
    aria-label={t('board.refresh')} title={t('board.refresh')}
    onClick={() => { void adapter.refresh(sessionId) }}>
    <IconRefresh spinning={status === 'loading'} />
  </button>

  return <section className={css.root} aria-label={t('board.title')} hidden={!visible}>
    {!isTeam && <header className={css.topBar}>
      <div className={css.topBarTitle}>
        <IconBoard size={14} />
        <h2>{t('board.title')}</h2>
      </div>
      {refreshButton}
    </header>}
    {status === 'loading' && <p className={css.notice} role="status">{t('board.loading')}</p>}
    {status === 'error' && <p className={css.errorNotice} role="alert"><IconAlert /><span>{t('board.error', { message: lastError?.message ?? t('board.unavailable') })}</span></p>}
    {status === 'unavailable' && <p className={css.notice} role="status"><IconAlert /><span>{t('board.unavailable')}</span></p>}
    {snapshot && (snapshot.isTeam
      ? <TeamViews key={JSON.stringify([sessionId, snapshot.teamId])} {...{ adapter, sessionId, t, openTeammate, visible, snapshot, unreadCount, refreshButton }}
          writable={status === 'ready' && snapshot.writable} />
      : status === 'ready' && <div className={css.emptyWrap}>
          <div className={css.empty}>
            <span className={css.emptyIcon} aria-hidden="true"><IconBoard size={20} /></span>
            <strong>{t('board.nonTeam')}</strong>
            <p>{t('board.nonTeamGuide')}</p>
          </div>
        </div>)}
  </section>
}

function TeamViews(props: ViewProps & { unreadCount: number; refreshButton: ReactNode }) {
  const { t, snapshot, writable, visible, adapter, sessionId, unreadCount, refreshButton } = props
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
    <header className={css.topBar}>
      <h2 className={css.srOnly}>{t('board.title')}</h2>
      <div className={css.segmented} role="group" aria-label={t('board.title')}>
        <button type="button" className={css.segment} aria-pressed={!discussion} onClick={() => setDiscussion(false)}>
          <IconOverview />
          <span>{t('board.overview')}</span>
          {tasks.length > 0 && <span className={css.segmentCount} aria-hidden="true" title={t('board.tasksDone', { done, total: tasks.length })}>
            {done}/{tasks.length}
          </span>}
        </button>
        <button type="button" className={css.segment} aria-pressed={discussion} onClick={() => setDiscussion(true)}>
          <IconDiscussion />
          <span>{t('board.discussion')}</span>
          {!discussion && unreadCount > 0 && <span className={css.segmentUnread} aria-hidden="true" title={t('board.unread', { count: unreadCount })}>{unreadCount}</span>}
        </button>
      </div>
      {refreshButton}
    </header>
    {!snapshot.writable && <p className={css.notice} role="status"><IconAlert /><span>{t('board.readOnly')}</span></p>}
    <div className={css.overview} hidden={discussion}>
      <OverviewEditor {...props} />
      <VisualProgress snapshot={snapshot} t={t} cache={cache} openGallery={openGallery} active={Boolean(visible && !discussion)} />
      <TeamProgress {...{ snapshot, t }} />
      <NativeTasks {...{ snapshot, t }} />
      <section className={css.section}>
        <div className={css.sectionHeader}>
          <h3>{t('roster')}</h3>
          <span className={css.sectionCount}>{snapshot.members.length}</span>
        </div>
        <div className={css.memberGrid}>
          {snapshot.members.map(member => <MemberCard key={member.id} {...props} {...{ member, mentionMember }} />)}
        </div>
      </section>
      <section className={css.section}>
        <div className={css.sectionHeader}>
          <h3>{t('board.milestones')}</h3>
          {snapshot.overview.milestones.length > 0 && <span className={css.sectionCount}>{snapshot.overview.milestones.length}</span>}
        </div>
        {snapshot.overview.milestones.length === 0 ? <p className={css.emptyInline}>{t('board.noMilestones')}</p> : (
          <ol className={css.timeline}>
            {[...snapshot.overview.milestones].sort((a, b) => b.seq - a.seq).map((milestone, idx) => <li key={milestone.seq} className={css.timelineItem}>
              <span className={css.timelineDot} data-latest={idx === 0 || undefined} aria-hidden="true" />
              <div className={css.timelineBody}>
                <div className={css.timelineMeta}>
                  <strong className={css.authorName}>{authorLabel(milestone.author, t)}</strong>
                  {milestone.groupId && <span className={css.badge} data-tone="neutral">
                    {snapshot.overview.groups.find(group => group.id === milestone.groupId)?.title || milestone.groupId}
                  </span>}
                  <Time value={milestone.time} />
                </div>
                <p className={css.timelineText}>{milestone.text}</p>
              </div>
            </li>)}
          </ol>
        )}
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
    <div className={css.heroHeader}>
      <div className={css.heroEyebrow}>
        <IconTarget />
        <h3 id={headingId}>{t('board.goal')}</h3>
      </div>
      {!draft && <button type="button" className={css.ghostButton} ref={editButton} disabled={!writable} onClick={() => {
        setError(null)
        setConflict(false)
        setDraft({ base: overview, title: overview.title, goal: overview.goal })
      }}>
        <IconEdit />
        <span>{t('board.edit')}</span>
      </button>}
    </div>
    {(!draft || conflict) && <div className={conflict ? css.publishedConflict : css.published}>
      {conflict && <h4 className={css.publishedHeading}>{t('board.published')}</h4>}
      {overview.title && <strong className={css.heroTitle}>{overview.title}</strong>}
      <p className={overview.goal ? css.heroGoal : css.emptyInline}>{overview.goal || t('board.noGoal')}</p>
      {overview.updatedAt && <div className={css.heroMeta}><Time value={overview.updatedAt} /></div>}
    </div>}
    {draft && <form className={css.editForm} onSubmit={event => { event.preventDefault(); void save() }}>
      <label className={css.field}>
        <span className={css.fieldLabel}>{t('board.teamTitle')}</span>
        <input className={css.input} ref={titleInput} value={draft.title} maxLength={120} disabled={!writable || saving}
          onChange={event => setDraft({ ...draft, title: event.target.value })} />
      </label>
      <label className={css.field}>
        <span className={css.fieldLabel}>{t('board.goal')}</span>
        <textarea className={css.textarea} rows={4} value={draft.goal} maxLength={2000} disabled={!writable || saving}
          onChange={event => setDraft({ ...draft, goal: event.target.value })} />
      </label>
      {conflict && <p className={css.conflictBanner} role="alert"><IconAlert /><span>{t('board.conflict')}</span></p>}
      {error && <p className={css.errorBanner} role="alert"><IconAlert /><span>{t('board.saveError', { message: error })}</span></p>}
      <div className={css.formActions}>
        {conflict && <button type="button" className={css.accentOutlineButton} onClick={rebase} disabled={!writable || saving || overview.revision === draft.base.revision}>
          {t('board.useLatestRevision')}
        </button>}
        <button type="submit" className={css.primaryButton} disabled={!writable || saving || conflict || (!titleChanged && !goalChanged)}>
          {t(saving ? 'board.saving' : 'board.save')}
        </button>
        <button type="button" className={css.ghostButton} disabled={saving} onClick={() => {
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
    <div className={css.sectionHeader}>
      <div className={css.sectionTitle}>
        <IconImage />
        <h3 id={heading}>{t('board.visualProgress')}</h3>
      </div>
      {images.length > 0 && <span className={css.sectionCount}>{images.length}</span>}
    </div>
    {!image ? <p className={css.emptyInline}>{t('board.noVisualProgress')}</p> : <div className={css.visualCard}>
      <button type="button" className={css.imageMain} aria-label={t('board.openImage', { label: imageLabel(image) })}
        onClick={event => openGallery(images, index, event.currentTarget)}>
        <BoardImage key={image.id} {...{ image, cache, t, active }} />
        <span className={css.zoomBadge} aria-hidden="true"><IconExpand /></span>
      </button>
      <div className={css.visualFooter}>
        <ImageDetails {...{ image, index, t }} total={images.length} />
        {images.length > 1 && <div className={css.imageStrip} role="group" aria-label={t('board.chooseSnapshot')}>
          {images.map(item => <button type="button" key={item.id} className={css.imageThumb}
            aria-label={t('board.selectImage', { label: imageLabel(item) })} aria-pressed={item.id === image.id}
            onClick={() => setSelected(item.id)}>
            <BoardImage image={item} {...{ cache, t, active }} lazy />
          </button>)}
        </div>}
      </div>
    </div>}
  </section>
}

function ImageDetails({ image, index, total, t }: { image: GalleryImage; index: number; total: number; t: Translate }) {
  return <div className={css.imageDetails}>
    <p className={css.imageCaption}>{imageLabel(image)}</p>
    <div className={css.imageMetaRow}>
      <strong className={css.authorName}>{authorLabel(image.author, t)}</strong>
      {image.group && <span className={css.badge} data-tone="info">{image.group}</span>}
      <Time value={image.time} />
      <span className={css.imageCounter} aria-live="polite">{t('board.imagePosition', { index: index + 1, total })}</span>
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
  if (!image) return null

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
      <header className={css.lightboxHeader}>
        <div className={css.sectionTitle}>
          <IconImage />
          <h3 id={heading}>{t('board.imageViewer')}</h3>
        </div>
        <button type="button" className={css.lightboxClose} ref={closeButton} aria-label={t('board.closeImage')} title={t('board.closeImage')} onClick={close}>
          <IconClose />
        </button>
      </header>
      <div className={css.lightboxStage}>
        <BoardImage key={image.id} {...{ image, cache, t }} active />
      </div>
      <footer className={css.lightboxFooter}>
        <ImageDetails {...{ image, index, t }} total={images.length} />
        {images.length > 1 && <div className={css.lightboxNav}>
          <button type="button" className={css.outlineButton} disabled={index === 0} onClick={() => move(-1)}>
            <IconChevronLeft />
            <span>{t('board.previousImage')}</span>
          </button>
          <button type="button" className={css.outlineButton} disabled={index === images.length - 1} onClick={() => move(1)}>
            <span>{t('board.nextImage')}</span>
            <IconChevronRight />
          </button>
        </div>}
      </footer>
    </div>
  </dialog>
}

function Progress({ label, done, total }: { label: string; done: number; total: number }) {
  const pct = total > 0 ? Math.round((done / total) * 100) : 0
  return <div className={css.progressItem}>
    <div className={css.progressHeader}>
      <span className={css.progressLabel}>{label}</span>
      <span className={css.progressPct} aria-hidden="true">{pct}%</span>
    </div>
    <progress className={css.progressBar} data-complete={(total > 0 && done >= total) || undefined}
      aria-label={label} max={Math.max(1, total)} value={done} />
  </div>
}

function groupStatusTone(status: Overview['groups'][number]['status']) {
  switch (status) {
    case 'done': return 'success'
    case 'in_progress': return 'info'
    case 'blocked': return 'warn'
    case 'pending': return 'neutral'
  }
}

function TeamProgress({ snapshot, t }: Pick<ViewProps, 'snapshot' | 't'>) {
  const { overview: { groups } } = snapshot
  const tasks = activeTasks(snapshot)
  const doneGroups = groups.filter(group => group.status === 'done').length
  const doneTasks = tasks.filter(task => task.status === 'completed').length
  return <>
    <section className={css.section}>
      <div className={css.sectionHeader}>
        <h3>{t('board.progress')}</h3>
      </div>
      <div className={css.progressCard}>
        {groups.length > 0 && <Progress label={t('board.groupsDone', { done: doneGroups, total: groups.length })} done={doneGroups} total={groups.length} />}
        {tasks.length > 0 && <Progress label={t('board.tasksDone', { done: doneTasks, total: tasks.length })} done={doneTasks} total={tasks.length} />}
        {groups.length === 0 && tasks.length === 0 && <p className={css.emptyInline}>{t('board.groupsDone', { done: 0, total: 0 })} · {t('board.tasksDone', { done: 0, total: 0 })}</p>}
      </div>
    </section>
    <section className={css.section}>
      <div className={css.sectionHeader}>
        <h3>{t('board.groups')}</h3>
        {groups.length > 0 && <span className={css.sectionCount}>{groups.length}</span>}
      </div>
      {groups.length === 0 ? <p className={css.emptyInline}>{t('board.noGroups')}</p> : (
        <div className={css.groupGrid}>
          {groups.map(group => {
            const tone = groupStatusTone(group.status)
            return <article key={group.id} className={css.card}>
              <header className={css.cardHeader}>
                <h4 className={css.cardTitle}>{group.title || group.id}</h4>
                <span className={css.badge} data-tone={tone}>
                  <span className={css.dot} data-tone={tone} data-pulse={group.status === 'in_progress' || undefined} aria-hidden="true" />
                  {t(`board.groupStatus.${group.status}`)}
                </span>
              </header>
              {group.summary && <p className={css.cardBody}>{group.summary}</p>}
              <div className={css.cardMeta}>
                {group.owners.length > 0 && <span className={css.metaChip}>{t('owner')}: {handles(group.owners)}</span>}
                <Time value={group.updatedAt} />
              </div>
            </article>
          })}
        </div>
      )}
    </section>
  </>
}

function activeTasks(snapshot: BoardSnapshot) {
  return snapshot.tasks.filter(task => !task.archived && task.status !== 'deleted')
}

function taskStatusTone(status: BoardSnapshot['tasks'][number]['status']) {
  switch (status) {
    case 'completed': return 'success'
    case 'in_progress': return 'info'
    default: return 'neutral'
  }
}

function NativeTasks({ snapshot, t }: Pick<ViewProps, 'snapshot' | 't'>) {
  const [status, setStatus] = useState('')
  const tasks = activeTasks(snapshot)
  const matching = tasks.filter(task => !status || status === task.status)
  return <section className={css.section}>
    <header className={css.sectionHeader}>
      <div className={css.sectionTitle}>
        <h3>{t('tasks')}</h3>
        {tasks.length > 0 && <span className={css.sectionCount}>{matching.length}/{tasks.length}</span>}
      </div>
      <label className={css.selectWrap}>
        <span className={css.selectLabel}>{t('board.taskFilter')}</span>
        <span className={css.selectControl}>
          <select className={css.select} value={status} onChange={event => setStatus(event.target.value)}>
            <option value="">{t('board.all')}</option>
            {taskStatuses.map(value => <option key={value} value={value}>{t(`status.${value}`)}</option>)}
          </select>
          <IconChevronDown />
        </span>
      </label>
    </header>
    {matching.length === 0 ? <p className={css.emptyInline}>{t(tasks.length ? 'board.noMatchingTasks' : 'empty')}</p> : (
      <ul className={css.list}>
        {matching.map(task => task.status !== 'deleted' && <li key={task.id} className={css.taskCard}>
          <div className={css.cardHeader}>
            <div className={css.taskSubjectRow}>
              <span className={css.dot} data-tone={taskStatusTone(task.status)} data-pulse={task.status === 'in_progress' || undefined} aria-hidden="true" />
              <strong className={css.taskSubject}>{task.subject}</strong>
            </div>
            <span className={css.badge} data-tone={taskStatusTone(task.status)}>{t(`status.${task.status}`)}</span>
          </div>
          {task.description && <p className={css.cardBody}>{task.description}</p>}
          <div className={css.cardMeta}>
            <span className={css.monoTag}>{task.id}</span>
            <span className={css.metaText}>{t('owner')}: {task.ownerName ? `@${task.ownerName}` : t('unowned')}</span>
            {task.status === 'pending' && <span className={css.badge} data-tone={task.ready ? 'success' : 'warn'}>{t(task.ready ? 'ready' : 'blocked')}</span>}
          </div>
          {task.blockedBy.length > 0 && <p className={css.blockedRow}>{t('blockedBy')}: {task.blockedBy.join(', ')}</p>}
        </li>)}
      </ul>
    )}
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
  const statusTone = approval ? 'warn' : running ? 'success' : member.status === 'failed' ? 'danger' : member.status === 'provisioning' ? 'info' : 'neutral'
  const leadId = snapshot.leadSessionId
  const canOpen = Boolean(leadId && reachable)

  async function open() {
    if (!leadId || !canOpen) return
    setError(null)
    try { await openTeammate(leadId, member.id, member.parentId) }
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

  return <article className={css.memberCard} data-state={statusTone} aria-label={`@${member.name}`}>
    <header className={css.cardHeader}>
      <div className={css.memberIdentity}>
        <span className={css.memberDot} data-tone={statusTone} data-pulse={(running && !approval) || undefined} aria-hidden="true" />
        <h4 className={css.memberHandle}>@{member.name}</h4>
        <span className={css.roleBadge} data-role={member.role}>{t(`board.role.${member.role}`)}</span>
      </div>
      <span className={css.badge} data-tone={statusTone}>{t(status)}</span>
    </header>
    <p className={css.memberModel}>{t('model')}: <span>{member.model ?? t('board.notSpecified')}</span></p>
    <p className={css.memberDesc}>{t('board.responsibility')}: {member.description || t('board.notSpecified')}</p>
    {activity?.pendingTool && <div className={css.pendingTool}>
      <IconTool />
      <span>{t('board.pendingTool')}:</span>
      <code>{activity.pendingTool}</code>
    </div>}
    <p className={css.memberActivity}>
      {activity?.lastActivityText ? `${t('board.lastActivity')}: ${activity.lastActivityText}` : t('board.noActivity')}
      {activity?.updatedAt && <> · <Time value={activity.updatedAt} /></>}
    </p>
    {error && <p className={css.errorBanner} role="alert"><IconAlert /><span>{t(error.key, { message: error.message })}</span></p>}
    <div className={css.memberActions}>
      <button type="button" className={css.subtleButton} disabled={!canOpen} onClick={() => { void open() }}>
        <IconExternal />
        <span>{t('open')}</span>
      </button>
      <button type="button" className={css.ghostButton} disabled={!writable || !reachable} onClick={() => mentionMember(member.name)}>
        <IconAt />
        <span>{t('board.mention')}</span>
      </button>
      {member.role === 'teammate' && (running || interrupting) &&
        <button type="button" className={css.dangerButton} disabled={!writable || !running || interrupting} onClick={() => { void interrupt() }}>
          <IconStop />
          <span>{t(interrupting ? 'board.interrupting' : 'board.interrupt')}</span>
        </button>}
    </div>
  </article>
}

function highlightMentions(text: string) {
  return text.split(/((?<![\w@.+-])@[a-z0-9]+(?:-[a-z0-9]+)*(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)*(?![\w@/-]))/gu).map((part, index) =>
    index % 2 && part.length <= 129 ? <mark className={css.mention} key={index}>{part}</mark> : part)
}

const PostText = memo(function PostText({ text }: { text: string }) {
  // Scan fences once. Unclosed fences remain literal and code never becomes HTML.
  const blocks = []
  let cursor = 0
  let opening: RegExpMatchArray | undefined
  for (const fence of text.matchAll(/^```([^\r\n]*)\r?($|\n)/gmu)) {
    if (!opening) {
      opening = fence
    } else if (!(fence[1] ?? '').trim()) {
      const start = opening.index ?? 0
      const end = fence.index ?? text.length
      const rawPreceding = text.slice(cursor, start)
      const preceding = (cursor > 0 ? rawPreceding.replace(/^\r?\n+/, '') : rawPreceding).replace(/\r?\n+$/, '')
      if (preceding) blocks.push(<span key={cursor}>{highlightMentions(preceding)}</span>)
      const code = text.slice(start + opening[0].length, end).replace(/^\r?\n/, '').replace(/\r?\n$/, '')
      blocks.push(<pre key={'code-' + start}><code>{code}</code></pre>)
      cursor = end + fence[0].length
      opening = undefined
    }
  }
  if (cursor < text.length) {
    const rawTail = text.slice(cursor)
    const tail = cursor > 0 ? rawTail.replace(/^\r?\n+/, '') : rawTail
    if (tail) blocks.push(<span key={cursor}>{highlightMentions(tail)}</span>)
  }
  return <div className={css.postBody}>{blocks}</div>
})

function postKindTone(kind: Post['kind']) {
  switch (kind) {
    case 'brief': return 'info'
    case 'update': return 'success'
    case 'decision': return 'done'
    case 'user': return 'user'
    case 'discussion': return 'neutral'
  }
}

function PostCard({ post, t, cache, openGallery, active }: ImageGalleryProps & { post: Post; t: Translate; active: boolean }) {
  const images = post.images?.map(image => ({ ...image, author: post.author, time: post.time })) ?? []
  const targets = new Set([...post.mentions, ...post.deliveries.map(delivery => delivery.target)])
  return <article className={css.postCard} data-kind={post.kind}>
    <header className={css.postHeader}>
      <div className={css.postAuthorRow}>
        <span className={css.avatar} data-tone={authorTone(post.author)} aria-hidden="true">{authorInitial(post.author, t)}</span>
        <strong className={css.authorName}>{authorLabel(post.author, t)}</strong>
        <span className={css.postSeq}>#{post.seq}</span>
        <span className={css.badge} data-tone={postKindTone(post.kind)}>{t(`board.kind.${post.kind}`)}</span>
      </div>
      <Time value={post.time} />
    </header>
    <PostText text={post.text} />
    {images.length > 0 && <div className={css.postImageStrip} role="group" aria-label={t('board.postImages')}>
      {images.map((image, index) => <button type="button" key={image.id} className={css.imageThumb}
        aria-label={t('board.openImage', { label: imageLabel(image) })} onClick={event => openGallery(images, index, event.currentTarget)}>
        <BoardImage {...{ image, cache, t, active }} lazy />
      </button>)}
    </div>}
    <footer className={css.postFooter}>
      {targets.size ? <div className={css.deliveryList} aria-label={t('board.recipients')}>
        {[...targets].map(target => {
          const delivery = post.deliveries.find(row => row.target === target)
          const deliveryStatus = delivery?.status ?? 'unconfirmed'
          const tone = deliveryStatus === 'failed' ? 'warn' : deliveryStatus === 'delivered' ? 'delivered' : 'neutral'
          return <span className={css.deliveryChip} key={target} data-tone={tone} title={delivery?.error}>
            @{target} · {t(`board.delivery.${deliveryStatus}`)}
          </span>
        })}
      </div> : <p className={css.deliveryQuiet}>{t('board.delivery.none')}</p>}
    </footer>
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
      <IconFilter />
      <label className={css.selectWrap}>
        <span className={css.selectLabel}>{t('board.postType')}</span>
        <span className={css.selectControl}>
          <select className={css.select} value={kind} onChange={event => setKind(event.target.value)}>
            <option value="">{t('board.all')}</option>
            {postKinds.map(value => <option key={value} value={value}>{t(`board.kind.${value}`)}</option>)}
          </select>
          <IconChevronDown />
        </span>
      </label>
      <label className={css.selectWrap}>
        <span className={css.selectLabel}>{t('board.author')}</span>
        <span className={css.selectControl}>
          <select className={css.select} value={author} onChange={event => setAuthor(event.target.value)}>
            <option value="">{t('board.all')}</option>
            {author && !authors.includes(author) && <option value={author}>{authorLabel(author, t)}</option>}
            {authors.map(name => <option key={name} value={name}>{authorLabel(name, t)}</option>)}
          </select>
          <IconChevronDown />
        </span>
      </label>
      <span className={css.filterCount}>{matching.length}</span>
    </div>
    <div className={css.posts} role="region" aria-label={t('board.posts')} tabIndex={0} ref={postsRegion}
      onScroll={event => {
        if (!active) return
        const { scrollHeight, scrollTop, clientHeight } = event.currentTarget
        nearBottom.current = scrollHeight - clientHeight - scrollTop <= bottomDistance
      }}>
      {matching.length === 0 ? <p className={css.emptyInline}>{t(posts.length ? 'board.noMatchingPosts' : 'board.noPosts')}</p> : (
        <ol className={css.postList}>
          {matching.map(post => <li key={post.id}><PostCard {...{ post, t, cache, openGallery, active }} /></li>)}
        </ol>
      )}
    </div>
    <form className={css.composerDock} onSubmit={event => { event.preventDefault(); void send() }}>
      <div className={css.composerBox}>
        <label className={css.composerField}>
          <span className={css.srOnly}>{t('board.message')}</span>
          <textarea className={css.composerInput} ref={textarea} rows={2} maxLength={messageLimit} value={message}
            placeholder={t('board.message')} disabled={!writable || sending} aria-describedby={`${wakeId} ${hintId}`}
            onChange={event => setMessage(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.repeat && !event.nativeEvent.isComposing) {
                event.preventDefault()
                void send()
              }
            }} />
        </label>
        <div className={css.chipBar} role="group" aria-label={t('board.mentions')}>
          {chips.map(name => <button type="button" className={css.chip} key={name} disabled={!writable || sending} onClick={() => insertMention(name)}>@{name}</button>)}
        </div>
        {error && <p role="alert" className={css.errorBanner}><IconAlert /><span>{t('board.sendError', { message: error })}</span></p>}
        <p id={wakeId} className={css.wakeHint}>{recipients.length ? t('board.expectedWake', { members: handles(recipients) }) : t('board.noWake')}</p>
        <div className={css.composerFooter}>
          <label className={css.checkLabel}>
            <input className={css.checkbox} type="checkbox" checked={announceOnly} disabled={!writable || sending} onChange={event => setAnnounceOnly(event.target.checked)} />
            <span>{t('board.announceOnly')}</span>
          </label>
          <div className={css.composerSubmitRow}>
            <span id={hintId} className={css.shortcutHint}>{t('board.shortcutHint')}</span>
            <button className={css.primaryButton} type="submit" disabled={!canSend} aria-keyshortcuts="Meta+Enter Control+Enter">
              <IconSend />
              <span>{t(sending ? 'board.sending' : 'board.send')}</span>
            </button>
          </div>
        </div>
      </div>
    </form>
  </div>
}
