/** Source-safe Swarm Team Board browser registration (DSH 0.3.0 additive extension). */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent-team/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { createElement } from 'react'
import { createBoardAdapter, type BoardRemote } from './board-adapter.ts'
import { TeamBoardPane, TeamBoardShortcut, TeamBoardTitle } from './TeamBoardPane.tsx'
import { PolicyConfig } from './management.js'
import { en, ja, es, fr, de, ru, pt, NS, zh, type TeamKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Swarm Team Board & fork policy copy (distinct from built-in `agent-team`). */
    'local.teamBoard': TeamKey
  }
}

/** Required browser services for navigation, slots, localized copy, and dynamic remotes. */
export const inject = ['sessions', 'uiWorkspace', 'slots', 'locale', 'remote']

/**
 * Register the Team Board locale dictionaries, management policy config page,
 * right-sidebar Team Board tab, and conversation-header shortcut cleanly alongside
 * built-in `@deepseek-ai/dsh-client-ui-agent-team` and `@deepseek-ai/dsh-client-ui-subagent`.
 * @param ctx - Client Context carrying the injected navigation, locale, slot, remote, and Session services.
 */
export function registerAgentTeamUi(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'local-team-board: dictionaries')
  const sessions = ctx.sessions

  ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
    name: 'plugins.row.config', key: '@local/dsh-agent-team-fork#fork-board', locale: NS,
  }, props => PolicyConfig({ ...props, t: key => props.t(`manage.${key}`) })))

  function openMember(leadSessionId: SessionId, childSessionId: SessionId, parentSessionId?: SessionId) {
    if (childSessionId === leadSessionId) ctx.uiWorkspace.openSession(leadSessionId)
    else ctx.uiWorkspace.openSession({ parentSessionId: parentSessionId ?? leadSessionId, childSessionId, mode: 'continuable' })
  }

  ctx.inject?.(['sidebarRight', 'sidebarRightTabs'], subCtx => {
    const id = '@local/dsh-agent-team-fork/board', kind = 'team-board'
    const t = subCtx.locale.bind(NS)
    const remote = subCtx.remote
    const adapter = createBoardAdapter(typeof remote?.$mount === 'function' ? async contribution => {
      const unmount = await remote.$mount(contribution as Parameters<typeof remote.$mount>[0])
      let api: BoardRemote | undefined
      try {
        const binding = subCtx.inject(['remote.teamBoard'], scope => {
          api = (scope.remote as typeof remote & { teamBoard: BoardRemote }).teamBoard
        })
        await binding
        if (!api) throw new Error('Team Board Remote namespace did not activate.')
        return { api, async dispose() { try { await binding.dispose() } finally { await unmount() } } }
      } catch (error) {
        await unmount()
        throw error
      }
    } : undefined)
    subCtx.effect(() => adapter.dispose)
    subCtx.on('connection/reset', adapter.reset)
    const list = sessions.list
    if (list) subCtx.effect(() => {
      let previous = list.getSnapshot()
      return list.subscribe(() => {
        const next = list.getSnapshot()
        const prevById = previous.byId ?? {}
        const nextById = next.byId ?? {}
        const prevProj = previous.projectionsBySession ?? {}
        const nextProj = next.projectionsBySession ?? {}
        const ids = new Set([
          ...Object.keys(prevById), ...Object.keys(nextById),
          ...Object.keys(prevProj), ...Object.keys(nextProj),
        ]) as Set<SessionId>
        for (const id of ids) {
          const runningChanged = prevById[id]?.running !== nextById[id]?.running
          const prevEnabled = prevProj[id]?.values?.agentTeam?.enabled
          const nextEnabled = nextProj[id]?.values?.agentTeam?.enabled
          if (prevEnabled !== nextEnabled) adapter.sessionChanged(id, Boolean(nextEnabled))
          else if (runningChanged) adapter.sessionChanged(id)
        }
        previous = next
      })
    })
    subCtx.effect(() => subCtx.sidebarRightTabs.register({
      id, kind, multiple: false, priority: 'extension', title: () => t('board.title'),
      guide: [{ id: 'open', order: 35, title: () => t('board.title'), description: () => t('board.guideDesc') }],
    }))
    function Pane(props: PropsRuntime<'sidebar.right.pane.tab'> & { t: typeof t }) {
      const visible = props.useTabInfo?.().tab.visible ?? true
      return createElement(TeamBoardPane, {
        key: props.sessionId, adapter, sessionId: props.sessionId, t: props.t, visible,
        openTeammate: (leadId, memberId, parentId) =>
          openMember(leadId as SessionId, memberId as SessionId, parentId as SessionId | undefined),
      })
    }
    subCtx.slots.inject('sidebar.right.pane.tab', () => subCtx.slots.register({
      name: 'sidebar.right.pane.tab', key: id, locale: NS,
    }, Pane))
    subCtx.slots.inject('sidebar.right.pane.tab.title', () => subCtx.slots.register({
      name: 'sidebar.right.pane.tab.title', key: id, locale: NS,
    }, props => createElement(TeamBoardTitle, { adapter, sessionId: props.sessionId, t: props.t })))
    subCtx.slots.inject('conversation.session.header.actions', () => subCtx.slots.register({
      name: 'conversation.session.header.actions', id: 'agent-team-board', order: -18, locale: NS,
    }, props => createElement(TeamBoardShortcut, {
      adapter, sessionId: props.sessionId, t: props.t, onOpen: () => subCtx.sidebarRight.openTabIn(props.sessionId, kind),
    })))
  })
}
