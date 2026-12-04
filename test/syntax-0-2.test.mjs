import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import webpack from 'webpack'

const root = path.resolve(import.meta.dirname, '..')

async function build(source) {
  const dir = await mkdtemp(path.join(tmpdir(), 'webpack-carve-0-2-'))
  await writeFile(path.join(dir, 'page.crv'), source)
  await writeFile(path.join(dir, 'index.js'), "export {default, frontmatter} from './page.crv'\n")
  await new Promise((resolve, reject) => {
    webpack({
      mode: 'production', target: 'node', context: dir,
      entry: './index.js', output: { path: path.join(dir, 'dist'), filename: 'bundle.cjs', library: { type: 'commonjs2' } },
      module: { rules: [{ test: /\.crv$/, use: [{ loader: path.join(root, 'loader.cjs') }] }] },
    }, (error, stats) => {
      if (error) return reject(error)
      if (stats.hasErrors()) return reject(new Error(stats.toString({ errors: true, warnings: true })))
      resolve()
    })
  })
  const output = await readFile(path.join(dir, 'dist', 'bundle.cjs'), 'utf8')
  await writeFile(path.join(dir, 'dist', 'bundle-copy.cjs'), output)
  return (await import(`${path.join(dir, 'dist', 'bundle-copy.cjs')}?t=${Date.now()}`)).default
}

test('renders the leaf extension line and a glued div name', async () => {
  const page = await build('::youtube[dQw4w9WgXcQ]{title="T" width=640}\n\n:::note\nA note.\n:::\n')
  assert.match(page.default, /<div class="ext-youtube" title="T" width="640">dQw4w9WgXcQ<\/div>/)
  assert.match(page.default, /<aside class="admonition note"/)
})

test('a later typed metadata block is not the page frontmatter', async () => {
  assert.equal((await build('x\n\n{#m}\n---yaml\nauthor: Ada\n---\n')).frontmatter, null)
  const both = await build('---\ntitle: T\n---\n\nx\n\n---yaml\nauthor: Ada\n---\n')
  assert.match(both.frontmatter.content, /title: T/)
})
