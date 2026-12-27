import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'
import webpack from 'webpack'

const root = path.resolve(import.meta.dirname, '..')
const scratch = await mkdtemp(path.join(tmpdir(), 'webpack-carve-syntax-0-2-'))
after(() => rm(scratch, { recursive: true, force: true }))

async function build(source, options = {}) {
  const dir = await mkdtemp(path.join(scratch, 'webpack-carve-0-2-'))
  await writeFile(path.join(dir, 'page.crv'), source)
  await writeFile(path.join(dir, 'index.js'), "export {default, frontmatter} from './page.crv'\n")
  await new Promise((resolve, reject) => {
    webpack({
      mode: 'production', target: 'node', context: dir,
      entry: './index.js', output: { path: path.join(dir, 'dist'), filename: 'bundle.cjs', library: { type: 'commonjs2' } },
      module: { rules: [{ test: /\.crv$/, use: [{ loader: path.join(root, 'loader.cjs'), options }] }] },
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

test('the published engine renders headings, tables, arrows, and a code renderer through webpack', async () => {
  const source = '= Heading\n\n|= Name |= Qty |\n| Tea | 3 |\n\nA --> B and <==> and <=> literal.\n\n```js\nconst x = 1\n```\n'
  const page = await build(source, { carveOptions: {
    codeBlockRenderer(node, defaultHtml) {
      return node.syntax === 'js' ? `<pre data-highlighted="js">${node.value}</pre>` : defaultHtml
    },
  } })
  assert.match(page.default, /<section id="Heading">/)
  assert.match(page.default, /<tr><th scope="col">Name<\/th><th scope="col">Qty<\/th><\/tr>/)
  assert.match(page.default, /<tr><td>Tea<\/td><td>3<\/td><\/tr>/)
  assert.match(page.default, /A → B and ⇔ and &lt;=&gt; literal/)
  assert.match(page.default, /<pre data-highlighted="js">const x = 1\n<\/pre>/)
})
