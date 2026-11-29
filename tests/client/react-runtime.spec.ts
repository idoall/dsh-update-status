/**
 * React 19 client runtime — DSH `0.2.3-alpha.3` upgrade guide
 * `v0.2.3-alpha.2/react-19-client-runtime`.
 *
 * DSH `0.2.3-alpha.2` put React 18.3 into the browser module table; the next
 * release (installed as `0.2.3-alpha.3`) provides React 19.3 instead and
 * compiles its clients against `@types/react` 19.3. A client plugin runs on
 * whatever React the table hands it, so this bundle must:
 *
 *   1. declare the React 19 development line, so `tsc` checks the APIs the
 *      runtime actually provides instead of the removed React 18 ones;
 *   2. keep taking React from the shared module table (`require('react')`,
 *      `require('react/jsx-runtime')`) rather than bundling a copy — an element
 *      created by a bundled React 18 copy does not render under React 19;
 *   3. stay clear of the APIs React 19 removed.
 *
 * Nothing here is a behavioural claim about the panel: the client half never
 * used a removed API, so the upgrade needed no component change. These
 * assertions are the guard that keeps it that way.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = new URL('../../', import.meta.url)
const read = (path: string): string => readFileSync(new URL(path, root), 'utf8')

interface Manifest {
  devDependencies?: Record<string, string>
}

const pkg = JSON.parse(read('package.json')) as Manifest

function clientSources(directory: string): string[] {
  const files: string[] = []
  for (const entry of readdirSync(directory)) {
    const path = join(directory, entry)
    if (statSync(path).isDirectory()) files.push(...clientSources(path))
    else if (/\.(ts|tsx)$/.test(entry)) files.push(path)
  }
  return files
}

const CLIENT_DIR = fileURLToPath(new URL('../../src/client/', import.meta.url))

describe('React 19 client runtime', () => {
  it('declares the React 19 development line DSH now provides', () => {
    const dev = pkg.devDependencies ?? {}
    // `^19.3.1` is the runtime DSH ships from 0.2.3-alpha.3 on; `~19.3` is the
    // type line its own packages compile against. React 18 types would let a
    // removed API (findDOMNode, defaultProps, …) pass `tsc` and fail in the page.
    expect(dev.react).toMatch(/^\^19\.3\./)
    expect(dev['@types/react']).toMatch(/^~19\.3\./)
  })

  it('takes React and the JSX runtime from the shared module table', () => {
    const shim = read('src/client/react.ts')
    expect(shim).toContain("require('react')")
    // No bundled React DOM: the shell owns the renderer and its module table.
    expect(shim).not.toContain('react-dom')
    const sources = clientSources(CLIENT_DIR).map(path => readFileSync(path, 'utf8'))
    expect(sources.some(source => /from\s+['"]react-dom/.test(source))).toBe(false)
  })

  it('uses no API React 19 removed', () => {
    // The React 19 upgrade guide's plugin-relevant removals. A string match is
    // enough: any of these spellings is a defect in this bundle, not a variant.
    const removed = [
      /ReactDOM\s*\./,
      /\bfindDOMNode\b/,
      /\bunmountComponentAtNode\b/,
      /\breact-dom\/test-utils\b/,
      /\bdefaultProps\b/,
      /\bpropTypes\b/,
      /\bcontextTypes\b/,
      /\bchildContextTypes\b/,
    ]
    for (const path of clientSources(CLIENT_DIR)) {
      const source = readFileSync(path, 'utf8')
      for (const pattern of removed) {
        expect(source, `${path} matches ${pattern}`).not.toMatch(pattern)
      }
    }
  })
})
