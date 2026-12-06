/**
 * Framework line — DSH `0.2.3-alpha.4`.
 *
 * A plugin never chooses its framework at runtime. DSH hands it
 * `@deepseek-ai/cordis` and `@deepseek-ai/schemastery` from the running
 * installation, and `@deepseek-ai/dsh-settings` is the service it relies on for
 * the Config form. What the *development* line names is therefore the surface
 * `tsc` and this suite compile against — and RELEASING.md requires it to be the
 * build that is actually installed, so the checks meet the declarations that
 * run instead of an older set.
 *
 * Two failure modes matter, and neither one raises a runtime error on its own:
 *
 *   1. the development line lags the installed Host, so a changed declaration
 *      passes the type check and breaks in the profile;
 *   2. the declared peer ranges stop admitting that line, so a profile install
 *      reports an unmet peer or resolves a second framework copy beside the
 *      plugin.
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

/** The `major.minor.patch` tuple a caret prerelease branch is written against. */
function tupleOf(version: string): string {
  const match = /^(\d+\.\d+\.\d+)-alpha\.\d+$/.exec(version)
  if (match === null) throw new Error(`not an alpha line: ${version}`)
  return match[1] as string
}

describe('framework line', () => {
  it('declares the line DSH 0.2.3-alpha.4 ships', () => {
    const dev = pkg.devDependencies ?? {}
    // `0.2.3-alpha.4` ships cordis 4.2.0-alpha.3, schemastery 3.20.0-alpha.3 and
    // its own settings service at 0.2.3-alpha.4. Naming the previous build would
    // keep `tsc` and the suite on a surface that is no longer installed.
    expect(dev['@deepseek-ai/dsh-settings']).toBe('0.2.3-alpha.4')
    expect(dev['@deepseek-ai/cordis']).toBe('^4.2.0-alpha.3')
    expect(dev['@deepseek-ai/schemastery']).toBe('^3.20.0-alpha.3')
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
      const tuple = tupleOf(installedVersion(name))
      // A caret range whose lower bound is a prerelease of the same tuple admits
      // later prereleases of that tuple; a bare caret (`^4.0.4`) admits none.
      expect(peers[`@deepseek-ai/${name}`], `${name} peer range`).toContain(`^${tuple}-alpha.`)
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
