import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { apply, inject } from '../src/client/index.ts'
import { NS } from '../src/client/locales.ts'
import { apply as nodeApply } from '../src/index.ts'

async function bench(options: { withSidebar?: boolean } = {}) {
  const ctx = new Context()
  const openedTabs: unknown[] = []
  const registeredTabs: unknown[] = []
  const listListeners = new Set<() => void>()
  ctx.provide('sessions', {
    list: {
      getSnapshot: () => ({ byId: {}, projectionsBySession: {} }),
      subscribe: (fn: () => void) => { listListeners.add(fn); return () => { listListeners.delete(fn) } },
    },
  } as never)
  ctx.provide('uiWorkspace', { openSession: () => {} } as never)
  ctx.provide('remote', {})
  ctx.provide('locale', new LocaleRuntime(ctx))
  // Simulate built-in @deepseek-ai/dsh-client-ui-agent-team owning 'agent-team'.
  ctx.locale.register('agent-team' as never, 'en', { tasks: 'Shared tasks' })
  if (options.withSidebar !== false) {
    ctx.provide('sidebarRight', {
      openTabIn: (...args: unknown[]) => { openedTabs.push(args) },
    } as never)
    ctx.provide('sidebarRightTabs', {
      register: (def: unknown) => {
        registeredTabs.push(def)
        return () => {
          const idx = registeredTabs.indexOf(def)
          if (idx >= 0) registeredTabs.splice(idx, 1)
        }
      },
    } as never)
  }
  await ctx.plugin(SlotRegistry).await()
  const collapse = ctx.slots.register({
    name: 'root',
    children: {
      'conversation.session.header.actions': { kind: 'list', scope: 'session' },
      'sidebar.right.pane.tab': { kind: 'keyed', scope: 'session' },
      'sidebar.right.pane.tab.title': { kind: 'keyed', scope: 'session' },
      'plugins.row.config': { kind: 'keyed', scope: 'root' },
    },
  } as never, () => null)
  const fiber = ctx.plugin({ inject: [...inject], apply })
  await fiber.await()
  return { ctx, fiber, openedTabs, registeredTabs, collapse }
}

describe('local-team-board browser plugin (0.3.0 additive)', () => {
  it('registers under local.teamBoard without colliding with built-in agent-team', async () => {
    const b = await bench()
    expect(inject).toEqual(['sessions', 'uiWorkspace', 'slots', 'locale', 'remote'])
    expect(NS).toBe('local.teamBoard')
    const headerEntries = b.ctx.slots.entries('conversation.session.header.actions')
    expect(headerEntries.map(entry => entry.options.id)).toEqual(['agent-team-board'])
    expect(headerEntries[0]?.options.order).toBe(-18)
    expect(headerEntries[0]?.locale).toBe('local.teamBoard')
    expect(b.ctx.slots.entries('plugins.row.config').map(entry => entry.options.key)).toEqual([
      '@local/dsh-agent-team-fork#fork-board',
    ])
    expect(b.registeredTabs).toHaveLength(1)
    const t = b.ctx.locale.bind('local.teamBoard')
    expect(t('board.title')).toBe('Team Board')

    await b.fiber.dispose()
    expect(b.ctx.slots.entries('conversation.session.header.actions')).toEqual([])
    expect(b.ctx.slots.entries('plugins.row.config')).toEqual([])
    expect(b.registeredTabs).toHaveLength(0)
    expect(t('board.title')).toBe('board.title')
  })

  it('activates cleanly without sidebar services and still registers policy config', async () => {
    const b = await bench({ withSidebar: false })
    expect(b.ctx.slots.entries('conversation.session.header.actions')).toEqual([])
    expect(b.ctx.slots.entries('plugins.row.config').map(entry => entry.options.key)).toEqual([
      '@local/dsh-agent-team-fork#fork-board',
    ])
    expect(b.registeredTabs).toHaveLength(0)
    await b.fiber.dispose()
  })

  it('keeps the node half inert', () => {
    expect(() => { nodeApply() }).not.toThrow()
  })
})
