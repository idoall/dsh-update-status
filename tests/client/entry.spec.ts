/**
 * dsh-update-status — client entry wiring specs.
 *
 * Locks the LAN regression that made DSH `0.1.6-alpha.1` + this plugin look
 * broken from a bridge-served page: the client half used to gate the whole
 * feature on `connection.isLoopback === true`, so on any non-loopback origin it
 * never issued `POST /api/dsh-update-status.get-status`, the sidebar chip fell
 * back to this bundle's declared compatible release instead of the running
 * version, and the detail panel could not open at all.
 *
 * The entry point is a plain CJS-style module (`module.exports`, the shape the
 * DSH web module loader executes), so it is imported dynamically and driven
 * through a structural fake of the Cordis client context.
 */
import { describe, expect, it } from 'vitest'
import type { UpdateStatus } from '../../src/shared/types.ts'

interface RegisteredEntry {
  options: { name: string; id?: string; priority?: number; order?: number }
  component: (props: Record<string, unknown>) => unknown
}

interface RpcCall {
  channel: string
  endpoint: string
  payload: unknown
}

interface SettingsWrite {
  field: string
  value: unknown
}

interface Mounted {
  registered: RegisteredEntry[]
  effectLabels: string[]
  teardown: () => void
}

const status: UpdateStatus = {
  currentVersion: '0.2.0-rc.2',
  releases: [{
    version: '0.2.1-alpha.1',
    tag: 'next',
    publishedAt: '2026-09-10T03:12:53.293Z',
    line: '0.2.1',
    command: 'npm install -g @deepseek-ai/dsh@0.2.1-alpha.1',
  }],
  hasUpdate: true,
  cached: true,
  checkedAt: '2026-09-16T13:33:37.470Z',
  warning: null,
  warnings: [],
  installKind: 'npm-global',
  releaseUrl: 'https://example.test/releases',
  changelogUrl: 'https://example.test/releases',
  packageName: '@deepseek-ai/dsh',
  canApplyInPlace: false,
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0))

/** A Connection face that records the browser→Host reads this entry issues. */
function connectionRpc(isLoopback: boolean, calls: RpcCall[], payload: UpdateStatus = status): Record<string, unknown> {
  return {
    isLoopback,
    rpc: {
      call: async (channel: string, endpoint: string, body: unknown) => {
        calls.push({ channel, endpoint, payload: body })
        return { ok: true, value: payload }
      },
    },
  }
}

/**
 * A structural stand-in for the official `ctx.configForms` seam — the DSH
 * 0.1.7 successor of the removed `settingsScope` service. `get(entryId)` hands
 * back the entry's shared form, whose `set(field, value)` answers whether the
 * Host accepted the write.
 */
function configForms(
  initial: { sidebarEnabled: boolean; cacheTtlMinutes: number },
  writes: SettingsWrite[],
  requestedIds: string[] = [],
) {
  const listeners = new Set<() => void>()
  const snapshot = {
    status: 'ready' as const,
    value: { ...initial },
    base: undefined,
    user: undefined,
    revision: 1,
    writable: true,
    mode: 'host' as const,
  }
  const form = {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    set: async (field: string, value: unknown) => {
      writes.push({ field, value })
      return true
    },
  }
  return {
    configForms: {
      get: (entryId: string) => {
        requestedIds.push(entryId)
        return form
      },
    },
    /** Simulate the Host answering with a new document (another surface edited it). */
    publish: (value: Partial<{ sidebarEnabled: boolean; cacheTtlMinutes: number }>) => {
      Object.assign(snapshot.value, value)
      snapshot.revision += 1
      for (const listener of [...listeners]) listener()
    },
  }
}

interface MountExtras {
  /** A stand-in for the `remote` service (the parent tracker, never the associated child). */
  remote?: Record<string, unknown>
  /** Every service-key list the entry asked `ctx.inject()` to wait for. */
  requested?: string[][]
}

/** Mount the real client entry against a structural Cordis client context. */
async function mount(connection: Record<string, unknown>, forms?: Record<string, unknown>, extras: MountExtras = {}): Promise<Mounted> {
  const client = await import('../../src/client/index.ts') as unknown as {
    apply: (ctx: unknown) => void
  }
  const registered: RegisteredEntry[] = []
  const effectLabels: string[] = []
  const disposers: Array<() => void> = []

  const ctx = {
    get: (name: string): unknown => (
      name === 'connection'
        ? connection
        : name === 'remote' && extras.remote !== undefined
          ? extras.remote
          : undefined
    ),
    slots: {
      // `ctx.inject(deps, cb)` is a child plugin whose apply-return is disposed
      // with the fiber; keep that contract so a slot registration leaked at
      // teardown is observable here.
      inject: (_name: string, callback: () => unknown): (() => void) => {
        const dispose = callback()
        if (typeof dispose === 'function') disposers.push(dispose as () => void)
        return () => {}
      },
      // The real ledger arbitrates a single slot by priority and drops the cell
      // when its entry is disposed; the fake mirrors the drop so a disposed
      // registration is observable as "not registered any more".
      register: (options: RegisteredEntry['options'], component: RegisteredEntry['component']): (() => void) => {
        const entry: RegisteredEntry = { options, component }
        registered.push(entry)
        return () => {
          const index = registered.indexOf(entry)
          if (index >= 0) registered.splice(index, 1)
        }
      },
    },
    // No settings seam by default: the worst case for a bridged page. The status
    // read must not depend on the settings channel being available.
    inject: (names: string[], callback: (ctx: unknown) => void): (() => void) => {
      extras.requested?.push([...names])
      if (names.includes('configForms') && forms !== undefined) callback(forms)
      // `remote` is the parent service; its namespaces are read by property
      // access (`remote.settings`), which Cordis 0.4 kept dotted.
      if (names.includes('remote') && extras.remote !== undefined) callback({ remote: extras.remote })
      return () => {}
    },
    effect: (setup: () => (() => void) | void, label?: string): (() => void) => {
      if (label !== undefined) effectLabels.push(label)
      const dispose = setup()
      if (typeof dispose === 'function') disposers.push(dispose)
      return () => {}
    },
    on: (): (() => void) => () => {},
  }

  client.apply(ctx)
  await flush()
  return {
    registered,
    effectLabels,
    teardown: () => { for (const dispose of disposers.splice(0)) dispose() },
  }
}

describe('client entry wiring', () => {
  it('reads the Host status on a non-loopback page', async () => {
    const calls: RpcCall[] = []
    const mounted = await mount(connectionRpc(false, calls))

    expect(calls).toEqual([
      { channel: '/api', endpoint: 'dsh-update-status.get-status', payload: { cacheTtlMinutes: 360 } },
    ])
    mounted.teardown()
  })

  it('reads the Host status on a loopback page too (one code path, no gate)', async () => {
    const calls: RpcCall[] = []
    const mounted = await mount(connectionRpc(true, calls))

    expect(calls.map(call => call.endpoint)).toEqual(['dsh-update-status.get-status'])
    mounted.teardown()
  })

  it('registers the default brand chip and overlay — without a settings or rail entry', async () => {
    const mounted = await mount(connectionRpc(false, []))

    expect(mounted.registered.map(entry => entry.options.name)).toEqual([
      'sidebar.brand.name',
      'shell.overlay',
    ])
    expect(mounted.registered.map(entry => entry.options.name)).not.toContain('settings.section')
    // A collapsed sidebar carries no entry of ours: DSH's `sidebar.footer.action`
    // row is one 36px-wide cell above `sidebar.settings`, and a second registrant
    // overflows it (it pushed the neighbouring plugin's entry off the screen edge).
    expect(mounted.registered.map(entry => entry.options.name)).not.toContain('sidebar.footer.action')
    // The chip keeps shadowing the official wordmark (lowest priority renders).
    expect(mounted.registered[0]?.options.priority).toBe(-10)
    mounted.teardown()
  })

  it('applies a persisted preference by reading, never by writing it back', async () => {
    // A stored `cacheTtlMinutes` must reach the status read as a read only: the
    // plugin has no business rewriting a preference on mount, on load, or after
    // a Host read. Only a user gesture may call set().
    const calls: RpcCall[] = []
    const writes: SettingsWrite[] = []
    const mounted = await mount(
      connectionRpc(false, calls),
      configForms({ sidebarEnabled: true, cacheTtlMinutes: 120 }, writes),
    )

    expect(writes).toEqual([])
    // The persisted preference wins: every read stays on the plugin's own route
    // and the last one follows the stored cache policy.
    expect(calls.every(call => call.channel === '/api' && call.endpoint === 'dsh-update-status.get-status')).toBe(true)
    expect(calls.at(-1)?.payload).toEqual({ cacheTtlMinutes: 120 })
    mounted.teardown()
  })

  it('addresses the settings form by the plugin Loader entry id', async () => {
    // DSH 0.1.7 identifies a form by the profile entry id, so a drift between
    // this string and cordis.patch.yml's `id` silently detaches the preferences
    // from their storage. Lock it here.
    const calls: RpcCall[] = []
    const requestedIds: string[] = []
    const mounted = await mount(
      connectionRpc(false, calls),
      configForms({ sidebarEnabled: true, cacheTtlMinutes: 360 }, [], requestedIds),
    )

    expect(requestedIds).toEqual(['dsh-update-status'])
    mounted.teardown()
  })

  it('performs no settings write at all when teardown runs', async () => {
    const writes: SettingsWrite[] = []
    const mounted = await mount(
      connectionRpc(false, []),
      configForms({ sidebarEnabled: true, cacheTtlMinutes: 120 }, writes),
    )

    mounted.teardown()
    await flush()
    expect(writes).toEqual([])
  })

  it('disposes the brand chip while the sidebar entry is hidden so the official occupant returns', async () => {
    // A single slot arbitrates by PRIORITY, not by content: a component that
    // returns null still occupies the cell, so the official brand occupant (and
    // the shell's own fallback) never rendered and the brand row went blank.
    // Disabling the preference must therefore remove the registration itself.
    const forms = configForms({ sidebarEnabled: true, cacheTtlMinutes: 360 }, [])
    const mounted = await mount(connectionRpc(false, []), forms)
    const brandNames = () => mounted.registered.filter(entry => entry.options.name === 'sidebar.brand.name')
    expect(brandNames()).toHaveLength(1)

    forms.publish({ sidebarEnabled: false })
    await flush()
    expect(brandNames()).toHaveLength(0)

    forms.publish({ sidebarEnabled: true })
    await flush()
    expect(brandNames()).toHaveLength(1)
    expect(brandNames()[0]?.options.priority).toBe(-10)

    mounted.teardown()
  })

  it('drops the brand chip on teardown even while the entry is shown', async () => {
    const forms = configForms({ sidebarEnabled: true, cacheTtlMinutes: 360 }, [])
    const mounted = await mount(connectionRpc(false, []), forms)
    expect(mounted.registered.some(entry => entry.options.name === 'sidebar.brand.name')).toBe(true)

    mounted.teardown()
    expect(mounted.registered.some(entry => entry.options.name === 'sidebar.brand.name')).toBe(false)
  })

  it('keeps its slots registered when no usable transport exists', async () => {
    const mounted = await mount({ isLoopback: false })

    expect(mounted.registered.map(entry => entry.options.name)).toContain('sidebar.brand.name')
    mounted.teardown()
  })

  it('owns exactly one lifecycle effect so teardown releases the channel', async () => {
    const mounted = await mount(connectionRpc(false, []))

    expect(mounted.effectLabels).toHaveLength(1)
    mounted.teardown()
  })

  it('wires the direct settings fallback through the parent remote service, never an associated-key spelling', async () => {
    // DSH 0.4.0-alpha.1 moved associated Cordis service keys from `remote.<ns>`
    // to `remote:<ns>` and keeps silently normalising the old spelling only for
    // now. A plugin that claims the whole 0.3.x line and the 0.4.0 prereleases
    // must not spell either form: it injects the parent `remote` and reads
    // `remote.settings` by property access, which both lines keep.
    const described: string[] = []
    const remote = {
      settings: {
        describe: async () => {
          described.push('describe')
          return { ok: true, value: { writable: true, hasDocument: true, namespaces: [] } }
        },
        mutate: async () => ({ ok: true, value: { ns: 'dsh-update-status', value: {}, revision: 1 } }),
      },
      $on: () => () => {},
    }
    const requested: string[][] = []
    const mounted = await mount(connectionRpc(false, []), undefined, { remote, requested })
    await flush()

    // With no official form the direct Host channel opens and reads through the
    // service the entry actually injected.
    expect(described.length).toBeGreaterThan(0)
    const keys = requested.flat()
    expect(keys).toContain('remote')
    expect(keys.filter(key => key.startsWith('remote.') || key.startsWith('remote:'))).toEqual([])
    mounted.teardown()
  })
})
