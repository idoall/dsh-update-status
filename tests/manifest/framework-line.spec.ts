/**
 * Framework line — DSH `0.3.0-rc.1`.
 *
 * A plugin never chooses its framework at runtime. DSH hands it
 * `@deepseek-ai/cordis` and `@deepseek-ai/schemastery` from the running
 * installation, and `@deepseek-ai/dsh-settings` is the service it relies on for
 * the Config form. What the *development* line names is therefore the surface
 * `tsc` and this suite compile against — and RELEASING.md requires it to be the
 * build that is actually installed, so the checks meet the declarations that
 * run instead of an older set.
 *
 * `0.3.0-rc.1` is the first release of this line to depend on *stable* cordis
 * (`4.2.0`) and stable schemastery (`3.20.0`); the previous line shipped
 * `-alpha.4` of both. The peer ranges therefore have to admit a bare
 * `X.Y.Z`, not only the alpha they were written against — which is why these
 * assertions evaluate the range instead of matching its spelling.
 *
 * Three failure modes matter, and none of them raises a runtime error on its own:
 *
 *   1. the development line lags the installed Host, so a changed declaration
 *      passes the type check and breaks in the profile;
 *   2. the declared peer ranges stop admitting that line, so a profile install
 *      reports an unmet peer or resolves a second framework copy beside the
 *      plugin;
 *   3. the bracketed range stops admitting the *stable* release of the line it
 *      names. DSH evaluates with `includePrerelease`, so `<0.4.0` still admits
 *      `0.3.0-rc.1` today and would silently drop the plugin the day `0.4.0`
 *      ships — the exact failure `0.1.11` moved `<0.2.0` to `<0.3.0` to prevent.
 *
 * These assertions are about the packaging contract, not the panel.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { compareSemver } from '../../src/shared/semver.ts'

const root = new URL('../../', import.meta.url)
const read = (path: string): string => readFileSync(new URL(path, root), 'utf8')

interface Manifest {
  devDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  dsh?: { engines?: { dsh?: string } }
}

const pkg = JSON.parse(read('package.json')) as Manifest
const FRAMEWORK = ['cordis', 'schemastery'] as const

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

/** `0.3.0-rc.1` → `0.3.0`: the release the line leads to. */
function stableOf(version: string): string {
  const match = /^(\d+\.\d+\.\d+)-/.exec(version)
  if (match === null) throw new Error(`no prerelease to strip: ${version}`)
  return match[1] as string
}

/**
 * npm caret semantics for one version, prereleases included.
 *
 * `^4.0.4` admits `4.2.0` but not `4.2.0-alpha.1` (a prerelease needs a lower
 * bound that is a prerelease of the same tuple), so a range is only a real
 * admission when a branch compares as at least the installed version. The upper
 * bound follows npm: `^0.2.3` stops at `0.3.0`, `^0.0.3` at `0.0.4`.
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
    const atOrAboveFloor = compareSemver(version, floor)
    const belowUpper = compareSemver(version, upper)
    return atOrAboveFloor !== undefined && belowUpper !== undefined && atOrAboveFloor >= 0 && belowUpper < 0
  })
}

describe('framework line', () => {
  it('declares the line DSH 0.3.0-rc.1 ships', () => {
    const dev = pkg.devDependencies ?? {}
    // `0.3.0-rc.1` ships cordis 4.2.0, schemastery 3.20.0 and its own settings
    // service at 0.3.0-rc.1. Naming the previous alpha build would keep `tsc` and
    // the suite on a surface that is no longer installed.
    expect(dev['@deepseek-ai/dsh-settings']).toBe('0.3.0-rc.1')
    expect(dev['@deepseek-ai/cordis']).toBe('^4.2.0')
    expect(dev['@deepseek-ai/schemastery']).toBe('^3.20.0')
  })

  it('installs the versions the line names', () => {
    expect(installedVersion('dsh-settings')).toBe(pkg.devDependencies?.['@deepseek-ai/dsh-settings'])
    for (const name of FRAMEWORK) {
      const declared = pkg.devDependencies?.[`@deepseek-ai/${name}`] ?? ''
      expect(installedVersion(name), `${name} resolved version`).toBe(declared.replace(/^\^/, ''))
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

  it('brackets the stable release of the line it names, not just its prereleases', () => {
    const range = pkg.dsh?.engines?.dsh ?? ''
    const match = /^>=(\S+) <(\S+)$/.exec(range)
    expect(match, `unexpected engine range: ${range}`).not.toBeNull()
    const ceiling = match?.[2] as string
    const stable = stableOf(installedVersion('dsh-settings'))
    // `<0.3.0` is satisfied by `0.3.0-alpha.1` only through includePrerelease, and
    // is not satisfied by `0.3.0` at all: a ceiling pinned to the same tuple as the
    // line it brackets drops the plugin the day that line goes stable.
    expect(compareSemver(stable, ceiling), `engine ceiling ${ceiling} must admit ${stable}`).toBeLessThan(0)
  })

  it('brackets the same line through the settings peer range', () => {
    const range = pkg.peerDependencies?.['@deepseek-ai/dsh-settings'] ?? ''
    const match = /^>=(\S+) <(\S+)$/.exec(range)
    expect(match, `unexpected settings peer range: ${range}`).not.toBeNull()
    const floor = match?.[1] as string
    const ceiling = match?.[2] as string
    const installed = installedVersion('dsh-settings')
    expect(compareSemver(floor, installed)).toBeLessThanOrEqual(0)
    expect(compareSemver(installed, ceiling)).toBeLessThanOrEqual(0)
    // A peer range that excludes the stable release of its own line makes every
    // install warn about an unmet peer the moment that line goes stable.
    expect(compareSemver(stableOf(installed), ceiling), `settings peer ceiling ${ceiling}`).toBeLessThan(0)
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
