/**
 * DSH Web client half. It shadows only `sidebar.brand.name` with a compact
 * name + version chip that fits the 24px brand row and leaves the official fish
 * (`sidebar.brand.mark`) untouched. The detail panel is an additive
 * `shell.overlay`, never a chat-area floating widget.
 *
 * Deliberately NO `sidebar.footer.action` entry. DSH renders that list in one
 * row directly above `sidebar.settings`, and the collapsed rail's content box is
 * only 36px wide (the 56px column minus its 10px inline padding) — room for the
 * single official action. A second registrant makes that shared, centred row
 * overflow: on a phone it pushed the neighbouring plugin's entry off the screen
 * edge and parked our own dot on the rail's border. The chip in the expanded
 * brand row is the entry, so a collapsed sidebar carries none.
 *
 * The status read and the detail panel are NOT restricted to a loopback page.
 * Connection RPC stays authenticated and reachable there. Settings select the
 * official form whenever available, including current LAN pages; see
 * settings/settingsChannel.ts for the legacy fallback.
 *
 * Preferences live in the Host-side `dsh-update-status` settings entry — the
 * plugin's own Loader entry, whose volatile `Config` fields DSH 0.1.7 projects
 * as that entry's form. Two client channels can serve it: the official
 * `ctx.configForms.get(entryId)` form (the successor of the removed
 * `settingsScope` service) and, when that form is absent or unavailable,
 * a direct Host channel over `remote.settings`. See
 * settingsChannel.ts.
 */

import type { ClientContext, ConnectionClient } from './contract.ts'
import { BrandName, type SharedUi, UpdatePanel } from './components.tsx'
import { SETTINGS_NAMESPACE, PanelStore, PreferencesStore, RestartStore, StatusStore } from './stores.ts'
import { configFormScope, configFormsOf } from './settings/configFormScope.ts'
import {
  createHostDirectScope,
  settingsInvalidationsOf,
  settingsRemoteFace,
  settingsRemoteOf,
  type SettingsRemoteLike,
} from './settings/hostDirectScope.ts'
import { createSettingsChannel } from './settings/settingsChannel.ts'
import { UPDATE_STATUS_CSS } from './styles.ts'

const PLUGIN_ID = 'dsh-update-status'
const CSS_TAG_ID = `${PLUGIN_ID}/styles`

function installStyles(): () => void {
  if (typeof document === 'undefined') return () => {}
  const existing = document.querySelector(`style[data-plugin-css="${CSS_TAG_ID}"]`)
  if (existing !== null) return () => {}
  const tag = document.createElement('style')
  tag.dataset.plugin = PLUGIN_ID
  tag.dataset.pluginCss = CSS_TAG_ID
  tag.textContent = UPDATE_STATUS_CSS
  document.head.appendChild(tag)
  return () => {
    const live = document.querySelector(`style[data-plugin-css="${CSS_TAG_ID}"]`)
    if (live?.parentNode !== undefined && live?.parentNode !== null) live.parentNode.removeChild(live)
  }
}

function connectionOf(ctx: ClientContext): ConnectionClient {
  try {
    const candidate = ctx.get('connection')
    return candidate !== null && typeof candidate === 'object' ? candidate as ConnectionClient : {}
  } catch {
    return {}
  }
}

function apply(ctx: ClientContext): void {
  const connection = connectionOf(ctx)
  const status = new StatusStore(connection)
  const preferences = new PreferencesStore()
  const panel = new PanelStore()
  const restart = new RestartStore(connection)
  const ui: SharedUi = { status, preferences, panel, restart }

  const disposers: Array<() => void> = []
  let stopped = false
  /** Own a subscription raised from an injection callback; release after teardown at once. */
  const own = (dispose: unknown): void => {
    if (typeof dispose !== 'function') return
    if (stopped) {
      try {
        (dispose as () => void)()
      } catch {
        // Contained.
      }
      return
    }
    disposers.push(dispose as () => void)
  }

  // The plugin's ONE storage contract is the Host settings entry
  // `dsh-update-status` (the plugin's own Loader entry id), but two client
  // channels can serve it: the official `configForms` form on any origin, and
  // a direct Host fallback when that form is absent or unavailable. Both use
  // the same Host authorization policy. See settingsChannel.ts.
  let remoteSettings: SettingsRemoteLike | undefined
  /** Read a service by name; `ctx.get` needs no inject declaration. */
  const getService = (name: string): unknown => {
    try {
      return ctx.get(name)
    } catch {
      return undefined
    }
  }
  /**
   * Resolve the direct channel's Remote namespace face. DSH 0.4.0-alpha.1 moved
   * the associated Cordis service key from `remote.settings` to
   * `remote:settings`; try the new key first and keep the old spelling as the
   * fallback for the 0.3.x line. `ctx.get` takes no inject spelling, so neither
   * form has to be declared anywhere.
   */
  const directRemote = (): SettingsRemoteLike | undefined => {
    if (remoteSettings !== undefined) return remoteSettings
    remoteSettings = settingsRemoteFace(getService('remote:settings'))
      ?? settingsRemoteFace(getService('remote.settings'))
    return remoteSettings
  }
  const channel = createSettingsChannel({
    openDirect: () => {
      const remote = directRemote()
      return remote === undefined ? undefined : createHostDirectScope(remote, SETTINGS_NAMESPACE)
    },
  })

  ctx.effect(() => {
    const disposeStyles = installStyles()
    const detach = preferences.attach(channel)
    // The mount read uses the cache policy the profile stored. The settings
    // document usually arrives one tick after the effect, so the first
    // authoritative value issues that read; later edits deliberately do not —
    // changing the duration never starts a request of its own. A profile that
    // stores the default policy costs no second read.
    let usedCacheTtl = preferences.getSnapshot().cacheTtlMinutes
    let storedPolicyApplied = false
    const applyStoredPolicyOnce = () => {
      if (storedPolicyApplied) return
      const snapshot = preferences.getSnapshot()
      if (snapshot.status === 'loading') return
      storedPolicyApplied = true
      if (snapshot.cacheTtlMinutes === usedCacheTtl) return
      usedCacheTtl = snapshot.cacheTtlMinutes
      void status.reload(snapshot.cacheTtlMinutes)
    }
    applyStoredPolicyOnce()
    const unsubscribe = preferences.subscribe(applyStoredPolicyOnce)
    // Every mount reads the Host's cached status, whichever page it is on; the
    // transport is authenticated and the Host route is the plugin's own. There is
    // no channel to project: the Host always answers with the newest release.
    void status.load(preferences.getSnapshot().cacheTtlMinutes)
    return () => {
      stopped = true
      unsubscribe()
      detach()
      for (const dispose of disposers.splice(0)) {
        try {
          dispose()
        } catch {
          // Contained.
        }
      }
      channel.dispose()
      restart.stop()
      status.stop()
      disposeStyles()
    }
  }, 'dsh-update-status: styles, settings channel and first status read')

  // Official seam first: it stays authoritative whenever it is not `unavailable`,
  // so any page keeps the official semantics (one shared describe mirror,
  // the official write queue) and pays no extra wire read. DSH 0.1.7 replaced
  // the per-namespace `settingsScope` service with these entry-addressed forms,
  // keyed by the Loader entry id the Host Config half owns (SETTINGS_NAMESPACE).
  try {
    ctx.inject(['configForms'], (raw: unknown) => {
      try {
        const forms = configFormsOf(raw)
        if (forms === undefined) return
        channel.setOfficial(configFormScope(forms.get<unknown>(SETTINGS_NAMESPACE)))
      } catch {
        // Unreadable settings seam: the preferences stay on their defaults.
      }
    })
  } catch {
    // No configForms seam on this host: the direct channel is the only hope.
  }

  // Direct Host channel. The Remote service can arrive before or after the
  // official scope, so `refresh()` re-evaluates the selection either way; the
  // document invalidation keeps this page in step with edits made elsewhere,
  // and a reconnect retries a read that was refused.
  //
  // Inject the PARENT `remote` service — a plain key on both Cordis lines — and
  // read the namespace through `ctx.get` (the new `remote:settings` key first,
  // the 0.3.x `remote.settings` spelling second). Injecting an associated key
  // either way would pin the plugin to one Cordis spelling. Every read here is
  // contained: one unreadable member must never abort the whole wiring.
  try {
    ctx.inject(['remote'], (raw: unknown) => {
      try {
        remoteSettings = settingsRemoteOf(raw)
          ?? settingsRemoteFace(getService('remote:settings'))
          ?? settingsRemoteFace(getService('remote.settings'))
          ?? remoteSettings
        channel.refresh()
        const invalidations = settingsInvalidationsOf(getService('remote'))
        if (invalidations !== undefined) own(invalidations(() => channel.reload()))
      } catch {
        // No usable Remote seam: the direct channel stays closed and the official
        // scope keeps its verdict.
      }
    })
  } catch {
    // No Remote seam: an unavailable official form has no usable fallback.
  }
  if (typeof ctx.on === 'function') {
    try {
      own(ctx.on('connection/reset', () => { channel.reload(); void restart.refresh() }))
    } catch {
      // No lifecycle event seam on this host.
    }
  }

  // Single slot: a compact name + version chip shadows the official wordmark
  // (priority 0). Lowest priority renders; never touch sidebar.brand.mark.
  //
  // The registration itself is conditional, and that is not a detail: a single
  // slot arbitrates by PRIORITY, not by what the component renders. A component
  // that returns null still OCCUPIES the cell, so the official occupant
  // (@deepseek-ai/dsh-client-ui-brand-official) and the shell's own fallback can
  // never come back. Turning the preference off therefore disposes our entry —
  // the previous winner leaves the ledger and the next-lowest occupant renders
  // again — and turning it back on registers a fresh one.
  ctx.slots.inject('sidebar.brand.name', () => {
    let registration: (() => void) | undefined
    const syncRegistration = (): void => {
      const enabled = preferences.getSnapshot().sidebarEnabled
      if (enabled && registration === undefined) {
        registration = ctx.slots.register({ name: 'sidebar.brand.name', priority: -10 }, () => BrandName({ ui }))
      } else if (!enabled && registration !== undefined) {
        registration()
        registration = undefined
      }
    }
    syncRegistration()
    const unsubscribe = preferences.subscribe(syncRegistration)
    return () => {
      unsubscribe()
      registration?.()
      registration = undefined
    }
  })

  // additive frame overlay for click/tap panel and narrow-view bottom sheet.
  ctx.slots.inject('shell.overlay', () => ctx.slots.register(
    { name: 'shell.overlay', id: 'dsh-update-status', order: 40 },
    () => UpdatePanel({ ui }),
  ))
}

module.exports = {
  name: PLUGIN_ID,
  inject: ['slots', 'connection'],
  apply,
}
