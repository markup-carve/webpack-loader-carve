import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import webpack from 'webpack'

const root = path.resolve(import.meta.dirname, '..')

async function project(t, files, options = {}) {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'webpack-carve-watch-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  for (const [name, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dir, name)), { recursive: true })
    await writeFile(path.join(dir, name), content)
  }
  const compiler = webpack({
    mode: 'development', devtool: false, target: 'node', context: dir,
    entry: './page.crv', output: { path: path.join(dir, 'dist') },
    module: { rules: [{ test: /\.crv$/, use: [{ loader: path.join(root, 'loader.cjs'), options }] }] },
  })
  return { dir, compiler }
}

const pageOf = (stats) => [...stats.compilation.modules].find((module) => module.resource?.endsWith('page.crv'))

function result(stats) {
  const { compilation } = stats
  return {
    output: String(pageOf(stats).originalSource()?.source() ?? ''),
    errors: compilation.errors.map((e) => e.message),
    warnings: compilation.warnings.map((w) => w.message),
    files: compilation.fileDependencies,
    missing: compilation.missingDependencies,
  }
}

async function build(t, files, options) {
  const { dir, compiler } = await project(t, files, options)
  const stats = await new Promise((resolve, reject) => compiler.run((error, value) => (error ? reject(error) : resolve(value))))
  return { dir, ...result(stats) }
}

test('a missing include is a missing dependency, relative to its including file', async (t) => {
  const { dir, missing } = await build(t, {
    'page.crv': '{{ gone.crv }}\n\n{{ sub/child.crv }}\n',
    'sub/child.crv': '{{ lost.crv }}\n',
  })
  assert.ok(missing.has(path.join(dir, 'gone.crv')))
  assert.ok(missing.has(path.join(dir, 'sub', 'lost.crv')))
})

test('an include that exists but cannot be used is a file dependency', async (t) => {
  const { dir, files } = await build(t, { 'page.crv': '{{ bin.crv }}\n\n{{ folder }}\n', 'bin.crv': 'foo\0bar', 'folder/x': '' })
  assert.ok(files.has(path.join(dir, 'bin.crv')))
  assert.ok(files.has(path.join(dir, 'folder')))
})

test('an include outside the root is not watched', async (t) => {
  const { dir, files, missing } = await build(t, { 'page.crv': '{{ ../outside.crv }}\n\n{{ https://example.com/x.crv }}\n' })
  for (const watched of [files, missing]) {
    assert.ok(!watched.has(path.join(dir, '..', 'outside.crv')))
    assert.ok(![...watched].some((file) => file.includes('example.com')))
  }
})

test('watch mode rebuilds the page when a missing include is created', { timeout: 10000 }, async (t) => {
  const { dir, compiler } = await project(t, { 'page.crv': '{{ gone.crv }}\n' })
  // A file as new as the first build is rebuilt once anyway, which would hide a missing watch.
  await utimes(path.join(dir, 'page.crv'), 1, 1)
  const rebuilt = await new Promise((resolve, reject) => {
    let builds = 0
    const watching = compiler.watch({ aggregateTimeout: 20 }, (error, stats) => {
      if (error) return reject(error)
      if (++builds === 1) return writeFile(path.join(dir, 'gone.crv'), 'Now here.\n')
      if (result(stats).output.includes('Now here.')) watching.close(() => resolve(result(stats)))
    })
    t.after(() => new Promise((done) => watching.close(done)))
  })
  assert.deepEqual(rebuilt.warnings, [])
})
