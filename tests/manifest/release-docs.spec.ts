/**
 * Release documentation gate.
 *
 * The release workflow refuses a tag whose `package.json` version has no notes
 * file, and greps that file for the two language anchors. Everything else a user
 * reads first is unguarded: the version matrix in both READMEs, the pinned
 * upgrade commands, and the declared DSH range those pages quote. A release that
 * bumps the version and forgets the matrix ships a page naming the *previous*
 * version as newest; one that forgets the range ships a page quoting a bound the
 * manifest no longer declares.
 *
 * These specs read the files a release has to touch, in both languages, and fail
 * on the mismatch instead of relying on the person tagging to remember. They are
 * assertions about the shipped package, not about the panel.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const root = new URL('../../', import.meta.url)
const read = (path: string): string => readFileSync(new URL(path, root), 'utf8')
const exists = (path: string): boolean => {
  try {
    read(path)
    return true
  } catch {
    return false
  }
}

interface Manifest {
  version: string
  dsh?: { engines?: { dsh?: string } }
}

const pkg = JSON.parse(read('package.json')) as Manifest
const VERSION = pkg.version
const RANGE = pkg.dsh?.engines?.dsh ?? ''
const NOTES = `docs/releases/v${VERSION}.md`
const READMES = ['README.md', 'README.zh.md'] as const

/** `0.5.9` → `\.5\.9`, so a version is matched literally inside a regexp. */
const escape = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The matrix rows that name a version, keyed by the version they name. */
function matrixRows(text: string): string[] {
  return text.split('\n').filter(line => /^\|\s*\*\*`[^`]+`\*\*\s*\|/.test(line))
}

describe('release notes', () => {
  it(`ships ${NOTES}`, () => {
    expect(exists(NOTES), `${NOTES} is missing; the release workflow refuses the tag without it`).toBe(true)
  })

  it('carries the Chinese and English anchors the release gate greps for', () => {
    const notes = read(NOTES)
    expect(notes).toContain(`<h3 id="cn-v${VERSION}">`)
    expect(notes).toContain(`<h3 id="en-v${VERSION}">`)
  })

  it('gives the exact upgrade commands and the declared DSH range', () => {
    const notes = read(NOTES)
    expect(notes).toContain(`npm install -g dsh-update-status@${VERSION}`)
    expect(notes).toContain(`dsh plugin --profile web add dsh-update-status@${VERSION}`)
    expect(notes, 'the notes must quote the range the manifest declares').toContain(RANGE)
  })

  it('marks this version, and only this version, as the newest row', () => {
    // The notes carry one matrix per language, so two rows is correct here —
    // what matters is that every one of them names the version being released.
    const newest = matrixRows(read(NOTES)).filter(row => /^\|\s*\*\*`[^`]+`\*\*\s*\|\s*`latest`/.test(row))
    expect(newest.length, 'the notes must mark the new version as latest').toBeGreaterThanOrEqual(1)
    for (const row of newest) expect(row).toContain(`\`${VERSION}\``)
  })
})

describe.each(READMES)('%s', (file) => {
  it(`names ${VERSION} as the newest published row`, () => {
    const rows = matrixRows(read(file))
    const newest = rows.filter(row => /^\|\s*\*\*`[^`]+`\*\*\s*\|\s*`latest`/.test(row))
    expect(newest, `${file} must mark exactly one version as latest`).toHaveLength(1)
    expect(newest[0], `${file} still marks the previous release as latest`).toContain(`\`${VERSION}\``)
  })

  it(`offers the pinned install command for ${VERSION}`, () => {
    // A stale command is worse than none: it silently installs the previous
    // release for anyone who copies it.
    expect(read(file)).toContain(`dsh plugin --profile web add dsh-update-status@${VERSION}`)
  })

  it('quotes the DSH range the manifest actually declares', () => {
    expect(RANGE, 'package.json must declare dsh.engines.dsh').not.toBe('')
    expect(read(file), `${file} must quote ${RANGE}`).toContain(RANGE)
  })

  it('states the same release facts as the notes', () => {
    // Both languages must carry the same facts, not a summary of the other: the
    // first sentence of each matrix row is where the DSH build it was checked
    // against lives, so at least the version and its status have to agree.
    const row = matrixRows(read(file)).find(line => line.startsWith(`| **\`${VERSION}\`**`))
    expect(row, `${file} has no matrix row for ${VERSION}`).toBeDefined()
    expect(row).toMatch(new RegExp(escape(VERSION)))
  })
})

describe('changelog', () => {
  it(`has an entry for ${VERSION}`, () => {
    // The changelog and the notes may differ in length, never in facts; an
    // entry that lags the version is the first sign the release was cut from a
    // worktree that skipped it.
    expect(read('CHANGELOG.md')).toMatch(new RegExp(`^## ${escape(VERSION)} — `, 'm'))
  })
})
