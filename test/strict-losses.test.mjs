import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import webpack from 'webpack'

const root = path.resolve(import.meta.dirname, '..')
const lossy = '= Keep\n\n[x](javascript:1)\n'

async function build(t, source, carveOptions) {
  const dir = await mkdtemp(path.join(tmpdir(), 'webpack-carve-strict-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeFile(path.join(dir, 'page.crv'), source)
  const stats = await new Promise((resolve, reject) => {
    webpack({
      mode: 'development', devtool: false, target: 'node', context: dir,
      entry: './page.crv', output: { path: path.join(dir, 'dist') },
      module: { rules: [{ test: /\.crv$/, use: [{ loader: path.join(root, 'loader.cjs'), options: { carveOptions } }] }] },
    }, (error, result) => (error ? reject(error) : resolve(result)))
  })
  const { errors, warnings } = stats.compilation
  return { errors: errors.map((e) => e.message), warnings: warnings.map((w) => w.message) }
}

test('a render loss under strictLosses fails the module and keeps its located warning', async (t) => {
  const { errors, warnings } = await build(t, lossy, { strictLosses: true })
  assert.equal(errors.length, 1)
  assert.match(errors[0], /the render lost content: destination-denied/)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /\[destination-denied\] \(line 3, column 1\)$/)
})

test('maxLosses does not hide a strict render loss', async (t) => {
  const { errors } = await build(t, lossy, { strictLosses: true, maxLosses: 0 })
  assert.equal(errors.length, 1)
  assert.match(errors[0], /the render lost content: destination-denied/)
})

test('maxLosses does not hide a strict render loss behind a document transform', async (t) => {
  const extensions = [{ name: 'acme.same', version: '1', props: {}, slots: {}, documentTransform: { transform: (view) => view } }]
  const { errors } = await build(t, lossy, { strictLosses: true, maxLosses: 0, extensions })
  assert.equal(errors.length, 1)
  assert.match(errors[0], /the render lost content: destination-denied/)
})

test('strictLosses accepts an allowed loss, a lossless page and an empty page', async (t) => {
  assert.deepEqual((await build(t, lossy, { strictLosses: true, allowLosses: ['destination-denied'] })).errors, [])
  assert.deepEqual((await build(t, '= Keep\n', { strictLosses: true })).errors, [])
  assert.deepEqual((await build(t, '', { strictLosses: true })).errors, [])
})
