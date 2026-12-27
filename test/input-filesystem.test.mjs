import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import webpack from 'webpack'

const root = path.resolve(import.meta.dirname, '..')

async function project(t, files) {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'webpack-carve-inputfs-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  for (const [name, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dir, name)), { recursive: true })
    await writeFile(path.join(dir, name), content)
  }
  return dir
}

async function build(dir, inputFileSystem, options = {}) {
  const compiler = webpack({
    mode: 'development', devtool: false, target: 'node', context: dir,
    entry: './page.crv', output: { path: path.join(dir, 'dist') },
    module: { rules: [{ test: /\.crv$/, use: [{ loader: path.join(root, 'loader.cjs'), options }] }] },
  })
  if (inputFileSystem) compiler.inputFileSystem = inputFileSystem
  const { compilation } = await new Promise((resolve, reject) => compiler.run((error, stats) => (error ? reject(error) : resolve(stats))))
  assert.deepEqual(compilation.errors.map((e) => e.message), [])
  const page = [...compilation.modules].find((module) => module.resource?.endsWith('page.crv'))
  return { output: String(page.originalSource().source()), warnings: compilation.warnings.map((w) => w.message) }
}

/** The disk with some files replaced or added, as a plugin that generates sources supplies it. */
function overlay(files) {
  const missing = (file) => Object.assign(new Error(`ENOENT: ${file}`), { code: 'ENOENT' })
  const view = {
    ...fs,
    readFileSync: (file, ...rest) => (files.has(file) ? Buffer.from(files.get(file)) : fs.readFileSync(file, ...rest)),
    statSync: (file, ...rest) => (files.has(file) ? { isFile: () => true, size: files.get(file).length } : fs.statSync(file, ...rest)),
    realpathSync(file) {
      if (files.has(file) && !fs.existsSync(file)) throw missing(file)
      return fs.realpathSync(file)
    },
  }
  return view
}

test('an include reads a replaced and a generated file from the input filesystem', async (t) => {
  const dir = await project(t, { 'page.crv': '{{ child.crv }}\n\n{{ gen/new.crv }}\n', 'child.crv': 'Physical.\n' })
  const files = new Map([[path.join(dir, 'child.crv'), 'Virtual.\n'], [path.join(dir, 'gen', 'new.crv'), 'Generated.\n']])
  const { output, warnings } = await build(dir, overlay(files))
  assert.match(output, /<p>Virtual\.<\/p>/)
  assert.match(output, /<p>Generated\.<\/p>/)
  assert.doesNotMatch(output, /Physical/)
  assert.deepEqual(warnings, [])
})

test('an input filesystem without the synchronous calls falls back to the disk', async (t) => {
  const dir = await project(t, { 'page.crv': '{{ child.crv }}\n', 'child.crv': 'Physical.\n' })
  const { output } = await build(dir, { ...fs, realpathSync: undefined })
  assert.match(output, /<p>Physical\.<\/p>/)
})

test('each refused include keeps its cause', async (t) => {
  const outside = await project(t, { 'secret.crv': 'Secret.\n' })
  const paths = ['link.crv', '../gone.crv', 'https://example.com/x', 'folder', 'gone.crv', 'child.crv/x', 'big.crv', 'big.bin']
  const dir = await project(t, {
    'page.crv': paths.map((name) => `{{ ${name} }}\n`).join('\n'),
    'child.crv': 'Text.\n',
    'folder/x': '',
    'big.crv': 'a'.repeat(8388609),
    'big.bin': Buffer.alloc(8388609),
  })
  await symlink(path.join(outside, 'secret.crv'), path.join(dir, 'link.crv'))
  const { output, warnings } = await build(dir)
  assert.doesNotMatch(output, /Secret/)
  const causes = Object.fromEntries(warnings.map((w) => w.match(/"(.*)" was not expanded: .*\[([a-z-]+)\]/)).filter(Boolean).map((m) => [m[1], m[2]]))
  assert.deepEqual(causes, {
    'link.crv': 'include-outside-root',
    '../gone.crv': 'include-outside-root',
    'https://example.com/x': 'include-outside-root',
    folder: 'include-unreadable',
    'gone.crv': 'include-not-found',
    'child.crv/x': 'include-not-found',
    'big.crv': 'include-budget',
    'big.bin': 'include-non-text',
  })
})

/** Runs each step after the build before it and returns the page of the last build. */
async function watch(t, dir, steps, prepare = () => {}) {
  const compiler = webpack({
    mode: 'development', devtool: false, target: 'node', context: dir,
    entry: './page.crv', output: { path: path.join(dir, 'dist') },
    module: { rules: [{ test: /\.crv$/, use: [{ loader: path.join(root, 'loader.cjs') }] }] },
  })
  return new Promise((resolve, reject) => {
    let step = 0
    prepare(compiler.inputFileSystem)
    const watching = compiler.watch({ aggregateTimeout: 20 }, async (error, stats) => {
      if (error) return reject(error)
      const page = [...stats.compilation.modules].find((module) => module.resource?.endsWith('page.crv'))
      const output = String(page.originalSource().source())
      // A build can repeat; the next step waits for the text that the one before it asked for.
      if (step && !output.includes(steps[step - 1].until)) return
      if (step === steps.length) return watching.close(() => resolve(output))
      await steps[step++].run()
    })
    t.after(() => new Promise((done) => watching.close(done)))
  })
}

for (const refuses of [false, true]) test(`watch mode follows an include link that changes its target${refuses ? ' without realpath options' : ''}`, { timeout: 10000 }, async (t) => {
  const dir = await project(t, { 'page.crv': '{{ current.crv }}\n', 'one.crv': 'One.\n', 'two.crv': 'Two.\n' })
  await symlink('one.crv', path.join(dir, 'current.crv'))
  const output = await watch(t, dir, [{
    async run() {
      await symlink('two.crv', path.join(dir, 'next.crv'))
      await rename(path.join(dir, 'next.crv'), path.join(dir, 'current.crv'))
      await writeFile(path.join(dir, 'page.crv'), '{{ current.crv }}\n\nEdited.\n')
    },
    until: 'Edited.',
  }], (inputFileSystem) => {
    const { realpathSync } = inputFileSystem
    if (refuses) inputFileSystem.realpathSync = (file, ...rest) => {
      if (rest.length) throw new TypeError('no options')
      return realpathSync.call(inputFileSystem, file)
    }
  })
  assert.match(output, /<p>Two\.<\/p>/)
})

test('watch mode reads an include again that was removed, edited and added back', { timeout: 10000 }, async (t) => {
  const dir = await project(t, { 'page.crv': '{{ child.crv }}\n', 'child.crv': 'Old.\n' })
  const output = await watch(t, dir, [
    { run: () => writeFile(path.join(dir, 'page.crv'), 'Removed.\n'), until: 'Removed.' },
    {
      async run() {
        await writeFile(path.join(dir, 'child.crv'), 'New.\n')
        await writeFile(path.join(dir, 'page.crv'), '{{ child.crv }}\n\nBack.\n')
      },
      until: 'Back.',
    },
  ])
  assert.match(output, /<p>New\.<\/p>/)
})

test('watch mode finds a missing include that is created below a linked folder', { timeout: 10000 }, async (t) => {
  const dir = await project(t, { 'page.crv': '{{ alias/child.crv }}\n', 'real/other.crv': '' })
  await symlink('real', path.join(dir, 'alias'))
  await watch(t, dir, [{ run: () => writeFile(path.join(dir, 'real', 'child.crv'), 'Created.\n'), until: '<p>Created.</p>' }])
})

test('a filesystem that refills all virtual files on a purge is refreshed once per build', async (t) => {
  const names = ['a.crv', 'b.crv', 'c.crv']
  const dir = await project(t, { 'page.crv': names.map((name) => `{{ ${name} }}\n`).join('\n'), ...Object.fromEntries(names.map((name) => [name, `${name}\n`])) })
  let purges = 0
  const { warnings } = await build(dir, { ...fs, _writeVirtualFile() {}, purge(what) { if (what) purges += 1 } })
  assert.deepEqual(warnings, [])
  assert.equal(purges, 1)
})

test('an include reads a virtual file that replaces a link on disk', async (t) => {
  const dir = await project(t, { 'page.crv': '{{ link.crv }}\n', 'target.crv': 'Physical.\n' })
  await symlink('target.crv', path.join(dir, 'link.crv'))
  const file = path.join(dir, 'link.crv')
  const view = overlay(new Map([[file, 'Virtual.\n']]))
  const { output } = await build(dir, { ...view, realpathSync: (name, ...rest) => (name === file ? file : fs.realpathSync(name, ...rest)) })
  assert.match(output, /<p>Virtual\.<\/p>/)
})

test('watch mode refreshes every include of a filesystem with a bound purge', { timeout: 10000 }, async (t) => {
  const dir = await project(t, { 'page.crv': 'Start.\n', 'a.crv': 'A.\n', 'b.crv': 'Old.\n' })
  let input
  const output = await watch(t, dir, [{
    async run() {
      input.statSync(path.join(dir, 'b.crv'))
      input.readFileSync(path.join(dir, 'b.crv'))
      await writeFile(path.join(dir, 'b.crv'), 'New.\n')
      await writeFile(path.join(dir, 'page.crv'), '{{ a.crv }}\n\n{{ b.crv }}\n\nEdited.\n')
    },
    until: 'Edited.',
  }], (inputFileSystem) => {
    input = inputFileSystem
    input.purge = input.purge.bind(input)
  })
  assert.match(output, /<p>New\.<\/p>/)
})

test('watch mode reports an include link that was deleted', { timeout: 10000 }, async (t) => {
  const dir = await project(t, { 'page.crv': '{{ link.crv }}\n', 'target.crv': 'Target.\n' })
  await symlink('target.crv', path.join(dir, 'link.crv'))
  const output = await watch(t, dir, [{
    async run() {
      await rm(path.join(dir, 'link.crv'))
      await writeFile(path.join(dir, 'page.crv'), '{{ link.crv }}\n\nEdited.\n')
    },
    until: 'Edited.',
  }], (inputFileSystem) => { inputFileSystem.realpathSync(path.join(dir, 'link.crv')) })
  assert.doesNotMatch(output, /Target/)
})

test('a filesystem that refuses realpath options still resolves links', async (t) => {
  const dir = await project(t, { 'page.crv': '{{ alias.crv }}\n', 'child.crv': 'Root.\n', 'real/part.crv': '{{ child.crv }}\n', 'real/child.crv': 'Nested.\n' })
  await symlink('real/part.crv', path.join(dir, 'alias.crv'))
  const { output } = await build(dir, {
    ...fs,
    realpathSync(file, ...rest) {
      if (rest.length) throw new TypeError('no options')
      return fs.realpathSync(file)
    },
  })
  assert.match(output, /<p>Nested\.<\/p>/)
})

test('an include leaves the rest of a cache alone that purges by prefix', async (t) => {
  const dir = await project(t, { 'page.crv': '{{ child.crv }}\n', 'child.crv': 'Text.\n' })
  const other = path.join(dir, 'other.js')
  const child = path.join(dir, 'child.crv')
  const cached = new Set([other, child])
  // As in the webpack that Next.js bundles: `exact` is ignored and every path below the given one goes.
  const { warnings } = await build(dir, {
    ...fs,
    purge(what) {
      if (what) for (const file of cached) if (file.startsWith(what)) cached.delete(file)
    },
  })
  assert.deepEqual(warnings, [])
  assert.deepEqual([...cached], [other])
})

test('an include root that the cache still reports as missing is used', async (t) => {
  const dir = await project(t, { 'page.crv': '{{ child.crv }}\n', 'child.crv': 'Physical.\n' })
  const view = overlay(new Map([[path.join(dir, 'child.crv'), 'Virtual.\n']]))
  const { output } = await build(dir, {
    ...view,
    statSync(file, options) {
      if (file === dir && !options) throw Object.assign(new Error('cached'), { code: 'ENOENT' })
      return view.statSync(file, options)
    },
  })
  assert.match(output, /<p>Virtual\.<\/p>/)
})
