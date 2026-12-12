/**
 * Running-DSH surface guard.
 *
 * The compatibility question these specs answer is not "does this repository
 * compile", which `tsc` already settles, but "does the DSH installation a user
 * actually runs still offer every surface this plugin stands on". A renamed
 * slot, a dropped route field or a moved settings service breaks a profile while
 * every local spec stays green.
 *
 * Two directions are locked:
 *
 *   A. the audit itself must *notice* each kind of drift — proved on fabricated
 *      install trees, so the guard cannot rot into a silent pass;
 *   B. the installation found on this machine must pass it — skipped, loudly,
 *      when the checkout is not next to a global DSH (a bare CI runner).
 *
 * The audited slots are not hand-listed twice: they are read out of the client
 * entry, so registering a new slot without extending the guard fails here.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { auditDshSurfaces, findRunningDsh, type DeclaredSurfaces } from './running-dsh-surfaces.ts'

const root = new URL('../../', import.meta.url)
const read = (path: string): string => readFileSync(new URL(path, root), 'utf8')

interface Manifest {
  dsh?: { engines?: { dsh?: string }; client?: { inject?: string[] } }
}

const pkg = JSON.parse(read('package.json')) as Manifest

/** The surfaces this plugin declares, taken from the manifest rather than copied. */
const DECLARED: DeclaredSurfaces = {
  enginesDsh: pkg.dsh?.engines?.dsh ?? null,
  clientInject: pkg.dsh?.client?.inject ?? [],
  // Read below from the client entry; the constant keeps the fixtures honest.
  slots: [],
}

/** Slot names the browser half actually fills, as registered in its entry. */
function registeredSlots(): string[] {
  const entry = read('src/client/index.ts')
  const names = [...entry.matchAll(/ctx\.slots\.inject\('([^']+)'/g)].map(match => match[1] as string)
  return [...new Set(names)].sort()
}

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, JSON.stringify(value, null, 2));
}

interface FixtureModule {
  name: string
  version?: string
  client?: boolean
}

/**
 * A minimal but faithful install tree: the two composed modules this plugin
 * injects, the slots it fills, the settings service it calls and the route
 * contract it registers against. Each case below removes exactly one of them.
 */
function makeInstall(options: {
  version?: string;
  modules?: FixtureModule[];
  slots?: string[];
  routeFields?: string[];
  configure?: boolean;
} = {}): string {
  const version = options.version ?? '0.3.0-rc.1'
  // Every module the manifest injects exists in a faithful tree, so a case only
  // has to name the ones it removes.
  const modules: FixtureModule[] = options.modules ?? [...DECLARED.clientInject, '@deepseek-ai/dsh-settings']
    .map(name => ({ name: name.replace('@deepseek-ai/', '') }))
  const slots = options.slots ?? ['sidebar.brand.name', 'shell.overlay']
  const routeFields = options.routeFields ?? ['path', 'methods', 'requestBody', 'fetch']
  const configure = options.configure ?? true
  const install = mkdtempSync(join(tmpdir(), 'dus-surfaces-'))
  const scoped = join(install, 'node_modules', '@deepseek-ai')
  mkdirSync(scoped, { recursive: true })
  writeJson(join(install, 'package.json'), { name: '@deepseek-ai/dsh', version })
  for (const module of modules) {
    const home = join(scoped, module.name)
    mkdirSync(join(home, 'lib', 'types'), { recursive: true })
    const exportsField: Record<string, unknown> = {
      '.': { types: './lib/types/index.d.ts', default: './lib/index.js' },
    }
    if (module.client !== false) exportsField['./client'] = './lib/client.js'
    writeJson(join(home, 'package.json'), {
      name: '@deepseek-ai/' + module.name,
      version: module.version ?? version,
      exports: exportsField,
    })
    writeFileSync(join(home, 'lib', 'client.js'), slots.map(slot => "export const s = '" + slot + "'").join('\n'))
    writeFileSync(join(home, 'lib', 'types', 'index.d.ts'), configure ? 'export declare class Settings {\n  configure(presentation: { auto?: boolean }): () => void\n}' : 'export declare class Settings {}')
    writeFileSync(join(home, 'lib', 'types', 'rpc.d.ts'), [
      'export interface ConnectionFetchRoute {',
      ...routeFields.map(field => '  readonly ' + field + ': unknown'),
      '}',
    ].join('\n'))
  }
  return install
}

/** Audit a fixture, then remove it. */
function audit(options: Parameters<typeof makeInstall>[0], declared: DeclaredSurfaces = DECLARED): string[] {
  const install = makeInstall(options)
  try {
    return auditDshSurfaces(install, declared)
  } finally {
    rmSync(install, { recursive: true, force: true })
  }
}

describe('the surface audit notices drift', () => {
  it('passes a faithful tree', () => {
    expect(audit({}, { ...DECLARED, slots: registeredSlots() })).toEqual([])
  })

  it('reports a client slot that no bundle declares any more', () => {
    const problems = audit({ slots: ['sidebar.brand.name'] }, { ...DECLARED, slots: registeredSlots() })
    expect(problems.join('\n')).toContain('client slot shell.overlay');
  })

  it('reports a route field the Connection contract dropped', () => {
    const problems = audit({ routeFields: ['path', 'methods', 'fetch'] }, { ...DECLARED, slots: registeredSlots() })
    expect(problems.join('\n')).toContain('ConnectionFetchRoute no longer declares requestBody');
  })

  it('reports an injected client module the installation does not carry', () => {
    const modules = [...DECLARED.clientInject, '@deepseek-ai/dsh-settings']
      .filter(name => name !== '@deepseek-ai/dsh-client-connection')
      .map(name => ({ name: name.replace('@deepseek-ai/', '') }))
    const problems = audit({ modules }, { ...DECLARED, slots: registeredSlots() })
    expect(problems.join('\n')).toContain('@deepseek-ai/dsh-client-connection is not installed');
  })

  it('reports an injected module that stopped exposing ./client', () => {
    const modules = [...DECLARED.clientInject, '@deepseek-ai/dsh-settings']
      .map(name => ({ name: name.replace('@deepseek-ai/', ''), client: name !== '@deepseek-ai/dsh-client-connection' }))
    const problems = audit({ modules }, { ...DECLARED, slots: registeredSlots() })
    expect(problems.join('\n')).toContain('no longer exposes ./client');
  })

  it('reports a Host settings service without configure()', () => {
    const problems = audit({ configure: false }, { ...DECLARED, slots: registeredSlots() })
    expect(problems.join('\n')).toContain('no longer exposes configure(presentation)');
  })

  it('reports a running build outside the declared engine range', () => {
    const problems = audit({ version: '0.4.0' }, { ...DECLARED, slots: registeredSlots() })
    expect(problems.join('\n')).toContain('at or above engines.dsh ceiling');
  })

  it('reports a declared range it cannot evaluate', () => {
    const problems = audit({}, { ...DECLARED, enginesDsh: 'latest', slots: registeredSlots() })
    expect(problems.join('\n')).toContain('is not a bounded range');
  })
})

describe('the declared surfaces match the client half', () => {
  it('audits exactly the slots the entry registers', () => {
    expect(registeredSlots()).toEqual(['shell.overlay', 'sidebar.brand.name'])
  })
})

const running = findRunningDsh()

describe.skipIf(running === null)('the running DSH installation', () => {
  it('still offers every surface this plugin uses', () => {
    const declared: DeclaredSurfaces = { ...DECLARED, slots: registeredSlots() }
    expect(DECLARED.enginesDsh, 'package.json must declare engines.dsh').not.toBeNull()
    expect(declared.clientInject.length, 'package.json must declare dsh.client.inject').toBeGreaterThan(0)
    expect(auditDshSurfaces(running as string, declared)).toEqual([])
  })
})
