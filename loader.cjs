'use strict'

const path = require('node:path')

/** Compile a Carve document to an ES module for webpack and Next.js. */
module.exports = function carveLoader(source) {
  const done = this.async()
  const options = typeof this.getOptions === 'function' ? this.getOptions() : {}
  const loader = this

  Promise.all([
    import('@markup-carve/carve'),
    import('@markup-carve/carve/node'),
    options.upgradeHints ? import('@markup-carve/carve/upgrade') : undefined,
  ]).then(([carve, node, upgrade]) => {
    const text = source.toString()
    const carveOptions = { rawHtml: false, ...(options.carveOptions ?? {}) }
    const sourceTexts = new Map([[loader.resourcePath, text]])
    let includes
    if (options.includes ?? true) {
      const root = options.includeRoot ?? loader.rootContext
      if (!path.isAbsolute(root)) throw new Error('includeRoot must be an absolute path')
      const resolve = node.fileSystemResolver(root)
      includes = {
        file: path.relative(root, loader.resourcePath).split(path.sep).join('/'),
        resolver(request) {
          const answer = resolve(request)
          if ('id' in answer) {
            const file = path.resolve(root, answer.id)
            sourceTexts.set(file, typeof answer.text === 'string' ? answer.text : new TextDecoder().decode(answer.text))
          }
          return answer
        },
      }
    }

    const { tree, diagnostics: parseDiagnostics, suppressedDiagnostics: parseSuppressed } = carve.parseWithDiagnostics(text, {
      headingIds: carveOptions.headingIds,
      extensions: carveOptions.extensions,
      includes,
    })
    for (const dependency of carve.includeDependencies(tree)) {
      if (dependency.read) loader.addDependency(path.resolve(options.includeRoot ?? loader.rootContext, dependency.file))
    }

    // Only a block on line 1 is page frontmatter (C2-B-161, C2-B-233); a later typed block is document metadata (C2-B-232).
    const first = tree.children[0]
    const front = first?.type === 'frontmatter' && (first.pos === undefined || first.pos.startLine === 1) ? first : undefined
    const frontmatter = front ? { format: front.format, content: front.value } : null
    // Includes have already been expanded in the tree. Render that same tree so
    // the HTML, dependency list, and parse diagnostics describe one parse.
    const { includes: _ignored, ...renderOptions } = carveOptions
    const rendered = carve.renderWithDiagnostics(tree, renderOptions)
    const reported = new Set()

    const located = (diagnostic) => {
      const file = diagnostic.file
        ? path.resolve(options.includeRoot ?? loader.rootContext, diagnostic.file)
        : loader.resourcePath
      const named = file !== loader.resourcePath ? `${file}, ` : ''
      const input = sourceTexts.get(file)
      if (!diagnostic.range || input === undefined) return `${diagnostic.message} [${diagnostic.code}]`
      const offset = carve.stringOffsetOfByte(input, diagnostic.range.startOffset)
      const before = input.slice(0, offset)
      const line = before.split('\n').length
      // C2-A-141 columns count Unicode code points, while JavaScript slices
      // and stringOffsetOfByte use UTF-16 code units.
      const column = [...before.slice(before.lastIndexOf('\n') + 1)].length + 1
      return `${diagnostic.message} [${diagnostic.code}] (${named}line ${line}, column ${column})`
    }
    const keyOf = (diagnostic, offset) => `${diagnostic.path ?? ''}\0${diagnostic.file ?? ''}\0${diagnostic.code}\0${diagnostic.message}\0${offset}`
    // The render pass repeats parse findings over a wider range, so a finding with a tree path is keyed without it.
    const keyed = (diagnostic) => keyOf(diagnostic, diagnostic.path === undefined ? diagnostic.range?.startOffset ?? '' : '')
    const emit = (diagnostic, key = keyed(diagnostic)) => {
      if (reported.has(key)) return
      reported.add(key)
      loader.emitWarning(new Error(located(diagnostic)))
    }
    for (const diagnostic of [...parseDiagnostics, ...rendered.diagnostics]) emit(diagnostic)
    const suppressed = parseSuppressed + rendered.suppressedDiagnostics
    if (suppressed) loader.emitWarning(new Error(`${suppressed} more diagnostics were not reported`))

    if (options.lint) {
      const lint = options.lint === true ? {} : options.lint
      const given = lint.rules ?? {}
      const proto = given !== null && typeof given === 'object' ? Object.getPrototypeOf(given) : undefined
      if (proto !== Object.prototype && proto !== null) throw new Error('lint.rules must be an object mapping rule ids to "on" or "off"')
      // Own entries only, so an id such as `__proto__` reaches the engine and is refused there.
      const rules = Object.fromEntries([...Object.entries(given), ...(lint.enabledRules ?? []).map((id) => [id, 'on'])])
      const ignored = new Set((lint.ignoredFiles ?? []).map((file) => path.resolve(loader.rootContext, file)))
      for (const diagnostic of carve.lint(text, { includes, extensions: carveOptions.extensions, rules, platforms: lint.platforms })) {
        if (diagnostic.severity === 'hint' && !lint.hints) continue
        const file = diagnostic.file
          ? path.resolve(options.includeRoot ?? loader.rootContext, diagnostic.file)
          : loader.resourcePath
        // Lint repeats parse findings, which are already out; its own findings are one per occurrence.
        if (ignored.has(file) || reported.has(keyed(diagnostic))) continue
        emit(diagnostic, keyOf(diagnostic, `lint ${diagnostic.range?.startOffset ?? ''}`))
      }
    }

    if (upgrade) {
      // Report rows can come with an unchanged source; `summary` rows are the self-check's own bookkeeping.
      const hints = new Set(upgrade.upgrade(text).records.filter((record) => record.class !== 'summary').map((record) =>
        `Carve 0.1 source: ${record.message} [${record.entry}]${record.line > 0 ? ` (line ${record.line})` : ''}`))
      for (const hint of hints) loader.emitWarning(new Error(hint))
    }

    done(null, [
      `export const source = ${JSON.stringify(text)};`,
      `export const html = ${JSON.stringify(rendered.html)};`,
      `export const frontmatter = ${JSON.stringify(frontmatter)};`,
      'export default html;',
      '',
    ].join('\n'))
  }).catch(done)
}

module.exports.raw = false
