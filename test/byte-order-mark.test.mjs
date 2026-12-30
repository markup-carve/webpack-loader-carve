import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import webpack from 'webpack'

const root = path.resolve(import.meta.dirname, '..')

async function build(t, source, options = {}, included = '') {
  const dir = await mkdtemp(path.join(tmpdir(), 'webpack-carve-bom-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeFile(path.join(dir, 'page.crv'), source)
  await writeFile(path.join(dir, 'sub.crv'), included)
  const stats = await new Promise((resolve, reject) => {
    webpack({
      mode: 'production', target: 'node', context: dir,
      entry: './page.crv', output: { path: path.join(dir, 'dist'), filename: 'bundle.cjs', library: { type: 'commonjs2' } },
      module: { rules: [{ test: /\.crv$/, use: [{ loader: path.join(root, 'loader.cjs'), options }] }] },
    }, (error, result) => (error ? reject(error) : resolve(result)))
  })
  assert.deepEqual(stats.compilation.errors, [])
  const page = (await import(pathToFileURL(path.join(dir, 'dist', 'bundle.cjs')).href)).default
  return { page, warnings: stats.compilation.warnings.map((w) => w.message) }
}

test('the source export keeps the byte-order mark and the page renders as without it', async (t) => {
  const source = '---\r\ntitle: T\r\n---\r\n\r\n= Title\r\n'
  const plain = await build(t, source)
  const marked = await build(t, `\uFEFF${source}`)
  assert.equal(marked.page.source, `\uFEFF${source}`)
  assert.equal(marked.page.html, plain.page.html)
  assert.deepEqual(marked.page.frontmatter, plain.page.frontmatter)
})

test('only the first of two byte-order marks is skipped', async (t) => {
  // C2-B-165: the second U+FEFF is text, so the line is no heading.
  const { page } = await build(t, '\uFEFF\uFEFF= Title\n')
  assert.equal(page.html, '<p>\uFEFF= Title</p>')
})

test('diagnostic positions do not count the byte-order mark', async (t) => {
  const { warnings } = await build(t, '\uFEFFä [x](javascript:1)\n\n[y](#nope) [z](javascript:2)\n', { lint: true })
  const positions = warnings.map((w) => w.match(/\[([a-z-]+)\] \((line \d+, column \d+)\)$/).slice(1).join(' '))
  assert.deepEqual(positions.sort(), [
    'broken-fragment-link line 3, column 1',
    'destination-denied line 1, column 3',
    'destination-denied line 3, column 12',
  ])
})

test('a page that includes itself keeps its own positions', async (t) => {
  const { warnings } = await build(t, '\uFEFF[x](javascript:1)\n\n{{ page.crv }}\n')
  assert.ok(warnings.some((w) => w.endsWith('[destination-denied] (line 1, column 1)')), JSON.stringify(warnings))
  assert.ok(warnings.some((w) => w.endsWith('[include-cycle] (line 3, column 1)')), JSON.stringify(warnings))
})

for (const [name, line, start] of [['a whole file', 1, ''], ['a later line', 3, 'Text.\n\n']]) {
  test(`positions in an included file do not count its byte-order mark: ${name}`, async (t) => {
    const { warnings } = await build(t, '{{ sub.crv }}\n', { lint: true }, `\uFEFF${start}[x](javascript:1) [y](#nope)\n`)
    for (const [code, column] of [['destination-denied', 1], ['broken-fragment-link', 19]]) {
      assert.ok(warnings.some((w) => w.includes(`[${code}] (`) && w.endsWith(`sub.crv, line ${line}, column ${column})`)), JSON.stringify(warnings))
    }
  })
}

test('a second byte-order mark in an included file is text and takes a column', async (t) => {
  const { warnings } = await build(t, '{{ sub.crv }}\n', {}, '\uFEFF\uFEFF[x](javascript:1)\n')
  assert.ok(warnings.some((w) => /\[destination-denied\] \(.*sub\.crv, line 1, column 2\)$/.test(w)), JSON.stringify(warnings))
})

test('an included file with a byte-order mark that is no text keeps its cause', async (t) => {
  const { warnings } = await build(t, '{{ sub.crv }}\n', {}, Buffer.from([0xef, 0xbb, 0xbf, 0x61, 0xff, 0x0a]))
  assert.ok(warnings.some((w) => w.includes('[include-non-text]')), JSON.stringify(warnings))
})
