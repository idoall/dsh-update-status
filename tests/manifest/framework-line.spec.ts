/**
 * Framework line — the DSH line this plugin supports, and the DSH this machine runs.
 *
 * A plugin never chooses its framework at runtime. DSH hands it
 * `@deepseek-ai/cordis` and `@deepseek-ai/schemastery` from the running
 * installation, and `@deepseek-ai/dsh-settings` is the service it relies on for
 * the Config form. What the *development* line names is the surface `tsc` and
 * this suite compile against.
 *
 * The compatibility policy is line-based: the declared range is capped at the
 * next minor boundary (`>=0.1.7-alpha.2 <0.4.0`), so every `0.3.x` release —
 * alpha, every RC, the stable, the patches — and the `0.4.0` prereleases are
 * inside, and `0.4.0` stable itself is refused until a deliberate release moves
 * the ceiling. An official RC bump therefore does not force a plugin release.
 * The development dependency follows the line the Host serves: it must stay
 * inside the declared range, and on the installed Host's line, while a newer RC
 * or a newer patch on that line is fine. That is why the installed DSH is read
 * here: a lagging *line*, not a lagging RC, is the failure this spec exists to
 * catch.
 *
 * The framework branches have to admit a bare `X.Y.Z`, not only the alpha they
 * were written against, so these assertions evaluate the range instead of
 * matching its spelling.
 *
 * Three failure modes matter, and none of them raises a runtime error on its own:
 *
 *   1. the development line leaves the line the installed Host serves, so a
 *      changed declaration passes the type check and breaks in the profile;
 *   2. the declared peer ranges stop admitting that line, so a profile install
 *      reports an unmet peer or resolves a second framework copy beside the
 *      plugin;
 *   3. the ceiling drifts off the policy: it must admit the stable release of
 *      the line it sits above (the `0.1.11` lesson) and refuse its own stable
 *      release — `0.4.0` — instead of silently claiming it.
 *
 * These assertions are about the packaging contract, not the panel.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { compareSemver } from '../../src/shared/semver.ts'
import { findRunningDsh } from './running-dsh-surfaces.ts'

const root = new URL('../../', import.meta.url)
const read = (path: string): string => readFileSync(new URL(path, root), 'utf8')

interface Manifest {
  devDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  dsh?: { engines?: { dsh?: string } }
}

const pkg = JSON.parse(read('package.json')) as Manifest
const FRAMEWORK = ['cordis', 'schemastery'] as const

/** The version a package inside an install tree declares, or `null` when absent. */
function versionAt(path: string): string | null {
  try {
    const manifest = JSON.parse(readFileSync(path, 'utf8')) as { version?: unknown }
    return typeof manifest.version === 'string' ? manifest.version : null
  } catch {
    return null
  }
}

interface RunningLine {
  /** The `@deepseek-ai/dsh` build the Host runs. */
  dsh: string
  /** The settings service that build serves; the value the dev line must name. */
  settings: string
  /** The framework versions that build hands to plugins. */
  framework: Record<typeof FRAMEWORK[number], string>
}

/**
 * The framework line the installed DSH carries, or `null` when this machine has
 * no global installation to read (a bare CI runner).
 */
function runningFrameworkLine(): RunningLine | null {
  const install = findRunningDsh()
  if (install === null) return null
  const dsh = versionAt(join(install, 'package.json'))
  const settings = versionAt(join(install, 'node_modules', '@deepseek-ai', 'dsh-settings', 'package.json'))
  const cordis = versionAt(join(install, 'node_modules', '@deepseek-ai', 'cordis', 'package.json'))
  const schemastery = versionAt(join(install, 'node_modules', '@deepseek-ai', 'schemastery', 'package.json'))
  if (dsh === null || settings === null || cordis === null || schemastery === null) return null
  return { dsh, settings, framework: { cordis, schemastery } }
}

/** The version `node_modules` actually resolved for a framework package. */
function installedVersion(name: string): string {
  const manifest = JSON.parse(read(`node_modules/@deepseek-ai/${name}/package.json`)) as { version?: string }
  if (typeof manifest.version !== 'string') throw new Error(`${name} has no version`)
  return manifest.version
}

/** The `major.minor.patch` tuple a caret branch or engine bound is written against. */
function tupleOf(version: string): string {
  const match = /^(\d+\.\d+\.\d+)(?:-[0-9A-Za-z.-]+)?$/.exec(version)
  if (match === null) throw new Error(`not a semantic version: ${version}`)
  return match[1] as string
}

/** `0.3.0-rc.1` → `0.3.0`: the release the line leads to. Stable input is kept. */
function stableOf(version: string): string {
  const match = /^(\d+\.\d+\.\d+)(?:-.*)?$/.exec(version)
  if (match === null) throw new Error(`not a semantic version: ${version}`)
  return match[1] as string
}

/** `0.4.0` → `0.3.0`: the stable release of the line the ceiling sits above. */
function previousMinorStableOf(ceiling: string): string {
  const match = /^(\d+)\.(\d+)\.0$/.exec(ceiling)
  if (match === null) throw new Error(`not a minor-line boundary: ${ceiling}`)
  const minor = Number(match[2])
  if (minor === 0) throw new Error(`no minor line below ${ceiling}`)
  return `${match[1]}.${minor - 1}.0`
}

/**
 * npm caret semantics for one version, prereleases included.
 *
 * node-semver's default rule: a prerelease matches a comparator set only when
 * that set carries a prerelease on the SAME `major.minor.patch` tuple. So
 * `^4.0.4` admits `4.2.0` but not `4.2.0-alpha.1`, and `^4.2.0-alpha.1` does not
 * admit `4.2.2-alpha.3` either — the tuple differs, which is why a new
 * framework prerelease tuple needs its own branch. With a single caret branch
 * that comparator is the floor itself. The upper bound follows npm:
 * `^0.2.3` stops at `0.3.0`, `^0.0.3` at `0.0.4`.
 */
function admitsCaret(range: string, version: string): boolean {
  return range.split('||').some((branch) => {
    const match = /^\s*\^(\S+)\s*$/.exec(branch)
    if (match === null) return false
    const floor = match[1] as string
    const parsed = /^(\d+)\.(\d+)\.(\d+)/.exec(floor)
    if (parsed === null) return false
    const [major, minor, patch] = [Number(parsed[1]), Number(parsed[2]), Number(parsed[3])]
    const upper = major > 0 ? `${major + 1}.0.0` : minor > 0 ? `0.${minor + 1}.0` : `0.0.${patch + 1}`
    if (version.includes('-') && (!floor.includes('-') || tupleOf(version) !== tupleOf(floor))) return false
    const atOrAboveFloor = compareSemver(version, floor)
    const belowUpper = compareSemver(version, upper)
    return atOrAboveFloor !== undefined && belowUpper !== undefined && atOrAboveFloor >= 0 && belowUpper < 0
  })
}

describe('framework line', () => {
  it('names one exact settings build, not a range', () => {
    // The suite compiles against the settings service the Host serves, so a
    // caret here would let `pnpm install` pick a build DSH never ships.
    expect(pkg.devDependencies?.['@deepseek-ai/dsh-settings']).toMatch(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/)
  })

  it('installs the versions the line names', () => {
    expect(installedVersion('dsh-settings')).toBe(pkg.devDependencies?.['@deepseek-ai/dsh-settings'])
    for (const name of FRAMEWORK) {
      const declared = pkg.devDependencies?.[`@deepseek-ai/${name}`] ?? ''
      // Admission, not equality: `^4.2.0` may resolve to the patch DSH shipped
      // next, and a patch inside the caret must not fail the suite.
      expect(admitsCaret(declared, installedVersion(name)), `${name} ${declared} must admit ${installedVersion(name)}`).toBe(true)
    }
  })

  it('admits that line through the declared framework peer ranges', () => {
    const peers = pkg.peerDependencies ?? {}
    for (const name of FRAMEWORK) {
      const installed = installedVersion(name)
      const range = peers[`@deepseek-ai/${name}`] ?? ''
      // `^4.0.4` alone admits neither a prerelease nor (for the tuple it names)
      // anything above its floor; the branch written for the line is what carries
      // the installed build, whether that build is an alpha or a stable version.
      expect(admitsCaret(range, installed), `${name} peer range ${range} must admit ${installed}`).toBe(true)
    }
  })

  it('admits the build the development line compiles against', () => {
    const range = pkg.dsh?.engines?.dsh ?? ''
    const match = /^>=(\S+) <(\S+)$/.exec(range)
    expect(match, `unexpected engine range: ${range}`).not.toBeNull()
    const floor = match?.[1] as string
    const ceiling = match?.[2] as string
    // DSH evaluates this range with `includePrerelease: true`, so a prerelease
    // inside the bounds is admitted — the comparison here is what decides that.
    expect(compareSemver(floor, installedVersion('dsh-settings'))).toBeLessThanOrEqual(0)
    expect(compareSemver(installedVersion('dsh-settings'), ceiling)).toBeLessThanOrEqual(0)
  })

  it('admits the stable release of the line below the ceiling, not just its prereleases', () => {
    const range = pkg.dsh?.engines?.dsh ?? ''
    const match = /^>=(\S+) <(\S+)$/.exec(range)
    expect(match, `unexpected engine range: ${range}`).not.toBeNull()
    const ceiling = match?.[2] as string
    const previous = previousMinorStableOf(ceiling)
    // A ceiling pinned at the same tuple as the line it brackets satisfies that
    // line's alphas and RCs only through includePrerelease and never its stable,
    // so the plugin would be dropped the day that line went stable (the `0.1.11`
    // lesson). `<0.4.0` must admit the `0.3.0` stable.
    expect(compareSemver(previous, ceiling), `engine ceiling ${ceiling} must admit ${previous}`).toBeLessThan(0)
  })

  it('caps the range at 0.4.0: all of 0.3.x and the 0.4.0 prereleases are inside', () => {
    const range = pkg.dsh?.engines?.dsh ?? ''
    const match = /^>=(\S+) <(\S+)$/.exec(range)
    expect(match, `unexpected engine range: ${range}`).not.toBeNull()
    const ceiling = match?.[2] as string
    // The policy is deliberate: everything below 0.4.0 is supported, so an
    // official RC — `0.3.0-rc.5` or a `0.4.0` prerelease — never forces a plugin
    // release; only the 0.4.0 stable line is left for a later decision.
    expect(ceiling).toBe('0.4.0')
  })

  it('admits everything below the ceiling and refuses 0.4.0 stable', () => {
    const range = pkg.dsh?.engines?.dsh ?? ''
    const match = /^>=(\S+) <(\S+)$/.exec(range)
    expect(match, `unexpected engine range: ${range}`).not.toBeNull()
    const floor = match?.[1] as string
    const ceiling = match?.[2] as string
    for (const version of ['0.1.7-alpha.2', '0.2.0', '0.3.0-alpha.1', '0.3.0-rc.5', '0.3.0-rc.99', '0.3.0', '0.3.1', '0.3.99', '0.4.0-alpha.1', '0.4.0-rc.99']) {
      expect(compareSemver(version, floor), `${version} must be at or above ${floor}`).toBeGreaterThanOrEqual(0)
      // DSH evaluates with includePrerelease: true, so every 0.4.0 prerelease
      // sorts below the 0.4.0 ceiling just as the 0.3.x patches do.
      expect(compareSemver(version, ceiling), `${version} must be below ${ceiling}`).toBeLessThan(0)
    }
    // The boundary itself is refused: 0.4.0 stable will need a plugin release.
    expect(compareSemver('0.4.0', ceiling)).toBeGreaterThanOrEqual(0)
  })

  it('brackets the same line through the settings peer range', () => {
    const range = pkg.peerDependencies?.['@deepseek-ai/dsh-settings'] ?? ''
    const match = /^>=(\S+) <(\S+)$/.exec(range)
    expect(match, `unexpected settings peer range: ${range}`).not.toBeNull()
    const floor = match?.[1] as string
    const ceiling = match?.[2] as string
    const installed = installedVersion('dsh-settings')
    const engine = /^>=(\S+) <(\S+)$/.exec(pkg.dsh?.engines?.dsh ?? '')
    // The peer range and the engine gate decide the same thing; keep them equal.
    expect(floor).toBe(engine?.[1])
    expect(ceiling).toBe(engine?.[2])
    expect(compareSemver(floor, installed)).toBeLessThanOrEqual(0)
    expect(compareSemver(installed, ceiling)).toBeLessThan(0)
  })

  it('keeps the pnpm release-age exclusions in step with that line', () => {
    const workspace = read('pnpm-workspace.yaml')
    const excluded = new Set(
      [...workspace.matchAll(/-\s*'(@deepseek-ai\/[^@']+)@([^']+)'/g)].map(match => `${match[1]}@${match[2]}`),
    )
    // pnpm refuses to install a package younger than its release-age guard allows
    // unless the version is named here; a stale list breaks the frozen install.
    expect(excluded.has(`@deepseek-ai/dsh-settings@${installedVersion('dsh-settings')}`)).toBe(true)
    for (const name of FRAMEWORK) {
      expect(excluded.has(`@deepseek-ai/${name}@${installedVersion(name)}`), `${name} exclusion`).toBe(true)
    }
  })
})

const running = runningFrameworkLine()

describe.skipIf(running === null)('the development line and the installed DSH', () => {
  it('stays on the line the installed Host serves', () => {
    // Line-based on purpose: a DSH RC bump inside the same major.minor.patch
    // must not force a plugin release, so the devDependency may lag the
    // installed RC. What it may not do is leave the line or the declared range.
    const declared = pkg.devDependencies?.['@deepseek-ai/dsh-settings'] ?? ''
    const range = pkg.dsh?.engines?.dsh ?? ''
    const match = /^>=(\S+) <(\S+)$/.exec(range)
    expect(match, `unexpected engine range: ${range}`).not.toBeNull()
    expect(compareSemver(match?.[1] as string, declared)).toBeLessThanOrEqual(0)
    expect(compareSemver(declared, match?.[2] as string)).toBeLessThanOrEqual(0)
    expect(tupleOf(declared)).toBe(tupleOf(running?.settings as string))
  })

  it('admits the framework versions the installed Host ships', () => {
    for (const name of FRAMEWORK) {
      const declared = pkg.devDependencies?.[`@deepseek-ai/${name}`] ?? ''
      const shipped = running?.framework[name] as string
      expect(admitsCaret(declared, shipped), `${name} devDependency ${declared} must admit ${shipped}`).toBe(true)
    }
  })

  it('declares an engine range that admits the installed Host', () => {
    const range = pkg.dsh?.engines?.dsh ?? ''
    const match = /^>=(\S+) <(\S+)$/.exec(range)
    expect(match, `unexpected engine range: ${range}`).not.toBeNull()
    const installed = running?.dsh as string
    expect(compareSemver(match?.[1] as string, installed)).toBeLessThanOrEqual(0)
    expect(compareSemver(installed, match?.[2] as string)).toBeLessThanOrEqual(0)
  })
})
