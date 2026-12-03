/** Source-safe Agent Teams browser registration. */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { createElement } from 'react'
import { createBoardAdapter, type BoardRemote } from './board-adapter.ts'
import { TeamBoardPane, TeamBoardShortcut, TeamBoardTitle } from './TeamBoardPane.tsx'
import { PolicyConfig } from './management.js'
import { TeamAction, type TeamActionInjected } from './TeamAction.tsx'
import { en, ja, es, fr, de, ru, pt, NS, zh, type TeamKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Agent Teams roster and task-board copy. */
    'agent-team': TeamKey
  }
}

/** Required browser services for navigation, slots, and localized copy. */
export const inject = ['sessions', 'uiWorkspace', 'slots', 'locale', 'remote', 'remote.commands']

/**
 * Register the Team locale dictionaries and the conversation-header action.
 * The panel reads the Lead Session's `agentTeam` projection from the shared
 * Session store; this registration performs no Team RPC.
 * @param ctx - Client Context carrying the injected navigation, locale, slot, and Session services.
 */
export function registerAgentTeamUi(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'client-ui-agent-team: dictionaries')
  const sessions = ctx.sessions
  const leadSessionId = (sessionId: SessionId): SessionId => {
    const address = sessions.binding(sessionId)?.session.getSnapshot().subagent?.address
    return address?.parentSessionId ?? sessionId
  }

  ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
    name: 'plugins.row.config', key: '@local/dsh-agent-team-fork#fork-management', locale: NS,
  }, props => PolicyConfig({ ...props, t: key => props.t(`manage.${key}`) })))

  function openMember(parentSessionId: SessionId, childSessionId: SessionId) {
    if (childSessionId === parentSessionId) ctx.uiWorkspace.openSession(parentSessionId)
    else ctx.uiWorkspace.openSession({ parentSessionId, childSessionId, mode: 'continuable' })
  }

  const actions: TeamActionInjected = {
    async executeManagement(sessionId, name, args, signal) {
      const response = await ctx.remote.commands.execute(sessionId, '/' + name + ' ' + JSON.stringify(args), [], signal)
      if (!response.ok) throw new Error(response.error.message)
      const result = response.value?.result
      if (!result || result.kind !== 'success' || typeof result.text !== 'string') throw new Error(result?.text ?? 'Team command unavailable')
      return JSON.parse(result.text)
    },
    openTeammate(sessionId: SessionId, childSessionId: SessionId): void {
      if ((sessions.retainInfo(sessionId).getSnapshot().retainedBy.mainView ?? 0) === 0) return
      openMember(leadSessionId(sessionId), childSessionId)
    },
  }

  ctx.slots.inject(
    'conversation.session.header.actions',
    () => ctx.slots.register({
      name: 'conversation.session.header.actions',
      id: 'agent-team',
      order: -20,
      locale: NS,
      inject: () => actions,
    }, TeamAction),
  )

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
      let previous = list.getSnapshot().byId
      return list.subscribe(() => {
        const next = list.getSnapshot().byId
        for (const id of new Set([...Object.keys(previous), ...Object.keys(next)]) as Set<SessionId>) {
          if (previous[id]?.running !== next[id]?.running) adapter.sessionChanged(id)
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
        openTeammate: (leadId, memberId) => openMember(leadId as SessionId, memberId as SessionId),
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
