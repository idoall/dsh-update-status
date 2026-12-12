/**
 * Running-DSH surface audit.
 *
 * This plugin lives on surfaces it does not own: the Connection exact-route
 * contract (`fetch.register`), the Host settings service (`configure`), the two
 * client slots it fills, and the six client modules its `dsh.client.inject` list
 * names. A DSH upgrade can rename or drop any of them without touching this
 * repository — the plugin still compiles, its own specs stay green, and the half
 * that broke only shows up in a running profile.
 *
 * The audit reads the *installed* DSH and reports every surface it can no longer
 * find. The slot and route checks read the packages that declare those names,
 * because a slot exists only as a string in a client bundle and the route
 * contract only as a type declaration — a miss is reported, never assumed safe.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { compareSemver } from '../../src/shared/semver.ts'

/** The parts of this plugin manifest the audit drives itself from. */
export interface DeclaredSurfaces {
  enginesDsh: string | null
  clientInject: readonly string[]
  slots: readonly string[]
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

function readJson(path: string): Record<string, unknown> | null {
  const text = readText(path)
  if (text === null) return null
  try {
    const parsed: unknown = JSON.parse(text)
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null
  } catch {
    return null
  }
}

/**
 * Locate the DSH installation a user actually runs.
 *
 * `DSH_SURFACES_ROOT` wins, so a checkout without a global install can still be
 * audited against one; otherwise the Node prefix global tree is used, then the
 * two Homebrew/usr-local conventions. Absent everywhere means "no install here",
 * which the spec skips on instead of inventing a failure.
 */
export function findRunningDsh(
  nodeExecPath: string = process.execPath,
  environment: Record<string, string | undefined> = process.env,
): string | null {
  const explicit = (environment.DSH_SURFACES_ROOT ?? '').trim()
  const prefix = dirname(dirname(nodeExecPath))
  const candidates = [
    explicit === '' ? null : explicit,
    join(prefix, 'lib', 'node_modules', '@deepseek-ai', 'dsh'),
    '/opt/homebrew/lib/node_modules/@deepseek-ai/dsh',
    '/usr/local/lib/node_modules/@deepseek-ai/dsh',
  ].filter((candidate): candidate is string => candidate !== null)
  return candidates.find(candidate => existsSync(join(candidate, 'package.json'))) ?? null
}

/** Every composed client bundle of the running installation, concatenated once. */
function clientBundleText(root: string): string {
  const scoped = join(root, 'node_modules', '@deepseek-ai')
  let entries: string[]
  try {
    entries = readdirSync(scoped)
  } catch {
    return ''
  }
  const parts: string[] = []
  for (const entry of entries) {
    const manifest = readJson(join(scoped, entry, 'package.json'))
    const exported = manifest === null ? null : (manifest.exports as unknown)
    if (exported === null || typeof exported !== 'object' || !('./client' in exported)) continue
    const bundle = readText(join(scoped, entry, 'lib', 'client.js'))
    if (bundle !== null) parts.push(bundle)
  }
  return parts.join('\n')
}

/**
 * A slot name counts as declared when a bundle carries it as a quoted literal.
 *
 * The shipped bundles are minified with backtick template literals
 * (``register({name:`shell.overlay`})``), while an unminified build and the
 * fixtures below use straight quotes; all three spellings name the same slot.
 */
function includesQuoted(text: string, name: string): boolean {
  return text.includes("'" + name + "'")
    || text.includes('"' + name + '"')
    || text.includes("`" + name + "`")
}

/** Does this type declaration still describe the Connection exact-route contract? */
function missingRouteFields(types: string | null): string[] {
  if (types === null) return ['@deepseek-ai/dsh-client-connection has no lib/types/rpc.d.ts']
  const at = types.indexOf('interface ConnectionFetchRoute')
  if (at < 0) return ['ConnectionFetchRoute is gone from @deepseek-ai/dsh-client-connection']
  const block = types.slice(at, at + 2_000)
  return (['path', 'methods', 'requestBody', 'fetch'] as const)
    .filter(field => !new RegExp('readonly' + '\\s+' + field + '\\b').test(block))
    .map(field => 'ConnectionFetchRoute no longer declares ' + field)
}

/**
 * Report every surface of `root` that no longer matches what this plugin uses.
 *
 * @param root - Absolute path of an installed `@deepseek-ai/dsh` package.
 * @param declared - The surfaces this plugin manifest depends on.
 * @returns One human-readable problem per missing surface; empty when compatible.
 */
export function auditDshSurfaces(root: string, declared: DeclaredSurfaces): string[] {
  const problems: string[] = []
  const runtime = readJson(join(root, 'package.json'))
  const version = typeof runtime?.version === 'string' ? runtime.version : null
  if (version === null) problems.push('no readable version in ' + join(root, 'package.json'))

  if (declared.enginesDsh !== null) {
    const match = /^>=(\S+) <(\S+)$/.exec(declared.enginesDsh)
    if (match === null || version === null) {
      problems.push('declared engines.dsh ' + JSON.stringify(declared.enginesDsh) + ' is not a bounded range')
    } else {
      const floor = match[1] as string
      const ceiling = match[2] as string
      // DSH evaluates this range with includePrerelease, so the plain ordering
      // comparison is exactly what decides whether a profile keeps the bundle.
      const aboveFloor = compareSemver(version, floor)
      const belowCeiling = compareSemver(version, ceiling)
      if (aboveFloor === undefined || aboveFloor < 0) problems.push('running DSH ' + version + ' is below engines.dsh floor ' + floor)
      if (belowCeiling === undefined || belowCeiling >= 0) problems.push('running DSH ' + version + ' is at or above engines.dsh ceiling ' + ceiling)
    }
  }

  for (const name of declared.clientInject) {
    const manifest = readJson(join(root, 'node_modules', ...name.split('/'), 'package.json'))
    if (manifest === null) {
      problems.push('injected client module ' + name + ' is not installed in the running DSH')
      continue
    }
    const exported = manifest.exports as unknown
    const exposesClient = exported !== null && typeof exported === 'object' && './client' in exported
    if (!exposesClient) problems.push('injected client module ' + name + ' no longer exposes ./client')
  }

  const bundles = clientBundleText(root)
  for (const slot of declared.slots) {
    if (!includesQuoted(bundles, slot)) problems.push('client slot ' + slot + ' is not declared by any composed client bundle')
  }

  const settingsTypes = readText(join(root, 'node_modules', '@deepseek-ai', 'dsh-settings', 'lib', 'types', 'index.d.ts'))
  if (settingsTypes === null) {
    problems.push('@deepseek-ai/dsh-settings has no lib/types/index.d.ts')
  } else if (!/configure\(presentation/.test(settingsTypes)) {
    problems.push('the Host settings service no longer exposes configure(presentation)')
  }

  problems.push(...missingRouteFields(readText(join(root, 'node_modules', '@deepseek-ai', 'dsh-client-connection', 'lib', 'types', 'rpc.d.ts'))))
  return problems
}
