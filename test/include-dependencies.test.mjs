import assert from 'node:assert/strict'
import fs from 'node:fs'
import { lutimes, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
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

/** Watches the page, runs `create` after the first build and returns the build that has its text. */
async function rebuilt(t, { dir, compiler }, create, links = []) {
  // A file as new as the first build is rebuilt once anyway, which would hide a missing watch.
  for (const file of ['page.crv', ...links]) await lutimes(path.join(dir, file), 1, 1)
  return new Promise((resolve, reject) => {
    let builds = 0
    const watching = compiler.watch({ aggregateTimeout: 20 }, (error, stats) => {
      if (error) return reject(error)
      // The watch starts after this call, and a file from before its start would be noticed in any case.
      if (++builds === 1) return void setTimeout(() => create().catch(reject), 300)
      if (result(stats).output.includes('Now here.')) watching.close(() => resolve(result(stats)))
    })
    t.after(() => new Promise((done) => watching.close(done)))
  })
}

test('watch mode rebuilds the page when a missing include is created', { timeout: 10000 }, async (t) => {
  const { dir, compiler } = await project(t, { 'page.crv': '{{ gone.crv }}\n' })
  const { warnings } = await rebuilt(t, { dir, compiler }, () => writeFile(path.join(dir, 'gone.crv'), 'Now here.\n'))
  assert.deepEqual(warnings, [])
})

for (const [name, links, include] of [
  ['link', { 'link.crv': 'real/gone.crv' }, 'link.crv'],
  ['chain of links', { 'link.crv': 'real/next.crv', 'real/next.crv': 'gone.crv' }, 'link.crv'],
  ['linked folder', { alias: 'real/new' }, 'alias/gone.crv'],
]) {
  test(`watch mode rebuilds the page when the missing target of a ${name} is created`, { timeout: 10000 }, async (t) => {
    const { dir, compiler } = await project(t, { 'page.crv': `{{ ${include} }}\n`, 'real/x': '' })
    for (const [link, target] of Object.entries(links)) await symlink(target, path.join(dir, link))
    const { warnings } = await rebuilt(t, { dir, compiler }, async () => {
      const file = path.join(dir, 'real', name === 'linked folder' ? 'new/gone.crv' : 'gone.crv')
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, 'Now here.\n')
    }, Object.keys(links))
    assert.deepEqual(warnings, [])
  })
}

const refuses = (call) => (file, ...rest) => {
  if (rest.length > 0) throw new TypeError('no options')
  return call(file)
}
for (const [name, target, input] of [
  ['through a linked folder and back up', 'alias/../gone.crv', {}],
  ['on the disk when webpack has no realpathSync', 'real/gone.crv', { realpathSync: undefined }],
  ['when the input filesystem takes no options', 'real/gone.crv', { realpathSync: refuses(fs.realpathSync), readlinkSync: refuses(fs.readlinkSync) }],
]) {
  test(`the missing target of a link is found ${name}`, async (t) => {
    const { dir, compiler } = await project(t, { 'page.crv': '{{ link.crv }}\n', 'real/deep/x': '' })
    await symlink('real/deep', path.join(dir, 'alias'))
    await symlink(target, path.join(dir, 'link.crv'))
    compiler.inputFileSystem = { ...fs, ...input }
    const stats = await new Promise((resolve, reject) => compiler.run((error, value) => (error ? reject(error) : resolve(value))))
    const { missing } = result(stats)
    assert.ok(missing.has(path.join(dir, 'link.crv')))
    assert.ok(missing.has(path.join(dir, 'real', 'gone.crv')))
    assert.ok(!missing.has(path.join(dir, 'gone.crv')))
  })
}

test('a link on the way to a missing target is watched', async (t) => {
  const { dir, compiler } = await project(t, { 'page.crv': '{{ link.crv }}\n', 'v1/x': '' })
  await symlink('v1', path.join(dir, 'alias'))
  await symlink('alias/gone.crv', path.join(dir, 'link.crv'))
  const stats = await new Promise((resolve, reject) => compiler.run((error, value) => (error ? reject(error) : resolve(value))))
  assert.ok(result(stats).missing.has(path.join(dir, 'alias', 'gone.crv')))
})

test('a long link target takes no quadratic number of file system calls', async (t) => {
  const { dir, compiler } = await project(t, { 'page.crv': '{{ link.crv }}\n' })
  await symlink(Array(400).fill('a').join('/'), path.join(dir, 'link.crv'))
  let calls = 0
  compiler.inputFileSystem = { ...fs, realpathSync: (...args) => { calls += 1; return fs.realpathSync(...args) } }
  await new Promise((resolve, reject) => compiler.run((error) => (error ? reject(error) : resolve())))
  assert.ok(calls < 4000, `${calls} calls`)
})

test('the missing target of a link is watched only inside the root', async (t) => {
  const { dir, compiler } = await project(t, { 'page.crv': '{{ out.crv }}\n\n{{ alias/up.crv }}\n', 'real/deep/x': '' })
  await symlink('../outside.crv', path.join(dir, 'out.crv'))
  await symlink('real/deep', path.join(dir, 'alias'))
  await symlink('../gone.crv', path.join(dir, 'real', 'deep', 'up.crv'))
  const stats = await new Promise((resolve, reject) => compiler.run((error, value) => (error ? reject(error) : resolve(value))))
  const { missing } = result(stats)
  assert.ok(missing.has(path.join(dir, 'out.crv')))
  assert.ok(!missing.has(path.join(dir, '..', 'outside.crv')))
  assert.ok(missing.has(path.join(dir, 'real', 'gone.crv')))
})

test('links without a target that lead back to themselves end the search', async (t) => {
  const { dir, compiler } = await project(t, { 'page.crv': '{{ loop }}\n', 'real/x': '' })
  await symlink('real/new', path.join(dir, 'alias'))
  await symlink('alias/../loop/deeper', path.join(dir, 'loop'))
  const stats = await new Promise((resolve, reject) => compiler.run((error, value) => (error ? reject(error) : resolve(value))))
  assert.ok(result(stats).missing.has(path.join(dir, 'loop')))
})

test('carveOptions.includes.depth limits the nesting', async (t) => {
  const files = { 'page.crv': '{{ a.crv }}\n', 'a.crv': '{{ b.crv }}\n', 'b.crv': 'Deep.\n' }
  const { output, warnings } = await build(t, files, { carveOptions: { includes: { depth: 1 } } })
  assert.match(output, /<p>\{\{ b\.crv \}\}<\/p>/)
  assert.deepEqual(warnings.map((w) => w.match(/\[([a-z-]+)\]/)[1]).sort(), ['include-depth', 'include-unresolved'])
})

test('carveOptions.includes.bytes and maxDiagnostics reach the engine', async (t) => {
  const small = await build(t, { 'page.crv': '{{ a.crv }}\n', 'a.crv': 'Text.\n' }, { carveOptions: { includes: { bytes: 1 } } })
  assert.ok(small.warnings.some((w) => w.includes('the size cap of 1 bytes. [include-budget]')), JSON.stringify(small.warnings))

  const capped = await build(t, { 'page.crv': '{{ x }}\n\n{{ y }}\n' }, { carveOptions: { includes: { maxDiagnostics: 1 } } })
  assert.equal(capped.warnings.filter((w) => w.includes('[include-not-found]')).length, 1)
  assert.ok(capped.warnings.some((w) => w.endsWith('1 more diagnostics were not reported')), JSON.stringify(capped.warnings))
})

test('carveOptions.includes.count limits the includes of a page', async (t) => {
  const { output, warnings } = await build(t, { 'page.crv': '{{ a.crv }}\n\n{{ a.crv }}\n', 'a.crv': 'Text.\n' }, { carveOptions: { includes: { count: 1 } } })
  assert.match(output, /<p>Text\.<\/p>\\n<p>\{\{ a\.crv \}\}<\/p>/)
  assert.ok(warnings.some((w) => w.includes('the cap of 1 includes. [include-budget]')), JSON.stringify(warnings))
})

test('carveOptions.includes refuses what the loader cannot pass on', async (t) => {
  const files = { 'page.crv': 'Text.\n' }
  for (const includes of [() => ({ error: 'not-found' }), false, { file: 'x.crv' }, { resolver() {} }]) {
    const { errors } = await build(t, files, { carveOptions: { includes } })
    assert.match(errors[0], /carveOptions\.includes takes only the limits depth, bytes, count and maxDiagnostics/)
  }
  assert.match((await build(t, files, { carveOptions: { includes: { deep: 1 } } })).errors[0], /unknown field deep/)
  assert.deepEqual((await build(t, files, { carveOptions: { includes: null } })).errors, [])
})

test('carveOptions.includes is checked with includes: false too', async (t) => {
  const files = { 'page.crv': '{{ a.crv }}\n', 'a.crv': 'Text.\n' }
  for (const limits of [{ depth: 100 }, { bytes: -1 }, { maxDiagnostics: 'many' }, { count: 1001 }, { deep: 1 }]) {
    const [on, off] = await Promise.all([true, false].map((includes) => build(t, files, { includes, carveOptions: { includes: limits } })))
    const [expected, actual] = [on, off].map(({ errors }) => errors[0]?.match(/option includes: .*/)?.[0])
    assert.ok(expected?.includes(Object.keys(limits)[0]))
    assert.equal(actual, expected)
  }
  const { output, errors } = await build(t, files, { includes: false, carveOptions: { includes: { depth: 1 } } })
  assert.match(output, /<p>\{\{ a\.crv \}\}<\/p>/)
  assert.deepEqual(errors, [])
})
