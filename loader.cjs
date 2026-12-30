'use strict'

const { isUtf8 } = require('node:buffer')
const disk = require('node:fs')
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
    const limits = carveOptions.includes ?? {}
    if (typeof limits !== 'object' || 'resolver' in limits || 'file' in limits) {
      throw new Error('carveOptions.includes takes only the limits depth, bytes, count and maxDiagnostics; the loader sets the resolver and the file')
    }
    let includes
    if (options.includes ?? true) {
      const root = options.includeRoot ?? loader.rootContext
      if (!path.isAbsolute(root)) throw new Error('includeRoot must be an absolute path')
      const { resolve, missingPaths } = inputFileResolver(loader, root, node.fileSystemResolver)
        ?? { resolve: node.fileSystemResolver(root), missingPaths: missingPathFinder(root, disk.realpathSync, disk.readlinkSync) }
      includes = {
        ...limits,
        file: path.relative(root, loader.resourcePath).split(path.sep).join('/'),
        resolver(request) {
          const answer = resolve(request)
          if ('id' in answer) {
            const file = path.resolve(root, answer.id)
            loader.addDependency(file)
            const included = typeof answer.text === 'string' ? answer.text : new TextDecoder('utf-8', { ignoreBOM: true }).decode(answer.text)
            if (file !== loader.resourcePath) sourceTexts.set(file, included)
            // `carve.lint` counts the byte-order mark of a string, but not of bytes; bytes that are no text stay bytes.
            if (included.charCodeAt(0) === 0xfeff && typeof answer.text !== 'string' && isUtf8(answer.text)) return { ...answer, text: included }
          } else if (answer.error !== 'outside-root') {
            const file = path.resolve(root, path.dirname(request.from), request.path)
            if (answer.error === 'not-found') for (const missing of missingPaths(file)) loader.addMissingDependency(missing)
            else loader.addDependency(file)
          }
          return answer
        },
      }
    } else {
      // The engine checks the limits only together with a resolver.
      carve.parseWithDiagnostics('', { includes: { ...limits, resolver: () => ({ error: 'not-found' }) } })
    }

    const { tree, diagnostics: parseDiagnostics, suppressedDiagnostics: parseSuppressed } = carve.parseWithDiagnostics(text, {
      headingIds: carveOptions.headingIds,
      extensions: carveOptions.extensions,
      includes,
    })

    // Only a block on line 1 is page frontmatter (C2-B-161, C2-B-233); a later typed block is document metadata (C2-B-232).
    const first = tree.children[0]
    const front = first?.type === 'frontmatter' && (first.pos === undefined || first.pos.startLine === 1) ? first : undefined
    const frontmatter = front ? { format: front.format, content: front.value } : null
    // Includes have already been expanded in the tree. Render that same tree so
    // the HTML, dependency list, and parse diagnostics describe one parse.
    const { includes: _ignored, ...renderOptions } = carveOptions
    const rendered = carve.renderWithDiagnostics(tree, renderOptions)
    const reported = new Set()
    const scanners = new Map()
    const positionIn = (file, input, byteOffset) => {
      let scanner = scanners.get(file)
      if (!scanner) scanners.set(file, scanner = positionScanner(input))
      return scanner(byteOffset)
    }

    const located = (diagnostic) => {
      const file = diagnostic.file
        ? path.resolve(options.includeRoot ?? loader.rootContext, diagnostic.file)
        : loader.resourcePath
      const named = file !== loader.resourcePath ? `${file}, ` : ''
      const input = sourceTexts.get(file)
      if (!diagnostic.range || input === undefined) return `${diagnostic.message} [${diagnostic.code}]`
      const { line, column } = positionIn(file, input, diagnostic.range.startOffset)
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
    // Strict losses (C2-H-130) leave no HTML; `render` throws them, and without `maxLosses` a cap of 0 cannot hide them.
    if (carveOptions.strictLosses && rendered.html === '') carve.render(tree, { ...renderOptions, maxLosses: undefined })

    if (options.lint) {
      const lint = options.lint === true ? {} : options.lint
      const given = lint.rules === undefined ? {} : lint.rules
      const proto = given !== null && typeof given === 'object' ? Object.getPrototypeOf(given) : undefined
      if ((proto !== Object.prototype && proto !== null) || Object.values(given).some((value) => value !== 'on' && value !== 'off')) {
        throw new Error('lint.rules must be an object mapping rule ids to "on" or "off"')
      }
      // Own entries only, so an id such as `__proto__` reaches the engine and is refused there.
      const rules = Object.fromEntries([...Object.entries(given), ...(lint.enabledRules ?? []).map((id) => [id, 'on'])])
      const ignored = new Set((lint.ignoredFiles ?? []).map((file) => path.resolve(loader.rootContext, file)))
      for (const diagnostic of carve.lint(text, { includes, extensions: carveOptions.extensions, headingIds: carveOptions.headingIds, rules, platforms: lint.platforms })) {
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

// webpack strips a byte-order mark from a string source but not from a buffer.
module.exports.raw = true

const INCLUDE_BYTES = 8388608
const refreshed = new WeakSet()

/**
 * The engine's `fileSystemResolver` over webpack's input filesystem, so an include sees the same generated or
 * overlaid files as an import. The containment test comes before any test of existence (C2-N-012 to C2-N-014).
 * Undefined where that filesystem lacks a needed call or the root.
 */
function inputFileResolver({ fs, _compilation: compilation }, root, diskResolver) {
  if (!['realpathSync', 'statSync', 'readFileSync'].every((name) => typeof fs?.[name] === 'function')) return undefined
  // webpack's cache forgets only watched paths, so it can hold the old target of a link or the old text of a file that
  // was no include for a while. Passing options skips it for links; a plugin may keep generated files in it, so those
  // are read after a purge.
  const purged = new Set()
  const refresh = (target) => {
    if (purged.has(target)) return
    purged.add(target)
    // webpack-virtual-modules clears and refills the whole cache on each call, so it gets one call per build.
    if (compilation && fs._writeVirtualFile) {
      if (refreshed.has(compilation)) return
      refreshed.add(compilation)
    }
    fs.purge?.(target, { exact: true })
  }
  const uncached = (name) => (target) => {
    try {
      return fs[name](target, {})
    } catch (error) {
      // Only a filesystem that refuses the options gets the call without them; a missing path stays missing.
      if (error.code && !error.code.startsWith('ERR_')) throw error
      refresh(target)
      return fs[name](target)
    }
  }
  const real = uncached('realpathSync')
  const canonical = (target) => canonicalPath(real, target)
  const base = canonical(root)
  // Options skip the cache here too; a generated root exists only in it.
  const hasRoot = (...options) => {
    try {
      return Boolean(fs.statSync(base, ...options))
    } catch {
      return false
    }
  }
  if (!hasRoot({}) && !hasRoot()) return undefined
  // The engine only reports a file over its cap. Its own resolver reads just the start of one on disk, which is
  // enough to tell binary from text; blanks stand in for a generated file.
  const oversized = (request) => {
    try {
      const { text } = diskResolver(root)(request)
      if (text?.length > INCLUDE_BYTES) return text
    } catch { /* the root is not on disk */ }
    return Buffer.alloc(INCLUDE_BYTES + 1, ' ')
  }
  const resolve = (request) => {
    if (/^[a-z]+:/i.test(request.path)) return { error: 'outside-root' }
    const target = canonical(path.resolve(base, path.dirname(request.from), request.path))
    const relative = path.relative(base, target)
    if (isOutside(relative)) return { error: 'outside-root' }
    refresh(target)
    try {
      const stat = fs.statSync(target)
      if (!stat.isFile()) return { error: 'unreadable' }
      const id = relative.split(path.sep).join('/')
      return { text: stat.size > INCLUDE_BYTES ? oversized(request) : fs.readFileSync(target), id }
    } catch (error) {
      return { error: error.code === 'ENOENT' || error.code === 'ENOTDIR' ? 'not-found' : 'unreadable' }
    }
  }
  return { resolve, missingPaths: missingPathFinder(root, real, uncached('readlinkSync')) }
}

function isOutside(relative) {
  return path.isAbsolute(relative) || relative.split(path.sep)[0] === '..'
}

/** `target` with the links in its existing part resolved. */
function canonicalPath(real, target) {
  try {
    return real(target)
  } catch {
    const parent = path.dirname(target)
    return parent === target ? target : path.join(canonicalPath(real, parent), path.basename(target))
  }
}

/**
 * Lists what to watch for a missing file: each link without a target on the way, then the path in the root that they
 * lead to. The path below such a link stays out: webpack's watcher spins on it.
 */
function missingPathFinder(root, real, readlink) {
  const base = canonicalPath(real, root)
  const linkWithoutTarget = (file) => {
    for (let at = file, last; at !== last; last = at, at = path.dirname(at)) {
      let target
      try {
        target = readlink(at)
      } catch (error) {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR') continue
        return undefined
      }
      try {
        real(at)
        return undefined
      } catch {
        return { link: at, target }
      }
    }
    return undefined
  }
  // A `..` leads out of the folder a link points to, not out of the folder that holds the link. Links stay in the path
  // otherwise, so that a change of their target is noticed.
  const follow = (from, target) => {
    const { root: top } = path.parse(target)
    let at = top ? path.resolve(from, top) : canonicalPath(real, from)
    let resolved = false
    for (const name of target.slice(top.length).split(path.sep === '/' ? '/' : /[\\/]/)) {
      if (name === '..' && !resolved) at = canonicalPath(real, at)
      resolved = name === '..' || (resolved && (name === '' || name === '.'))
      at = path.join(at, name)
    }
    return at
  }
  return (file) => {
    const paths = new Set()
    let next = file
    for (let found = linkWithoutTarget(next); found; found = linkWithoutTarget(next)) {
      if (paths.has(found.link)) return paths
      paths.add(found.link)
      next = path.join(follow(path.dirname(found.link), found.target), path.relative(found.link, next))
      if (isOutside(path.relative(base, canonicalPath(real, next)))) return paths
    }
    return paths.add(next)
  }
}

const CHECKPOINT_BYTES = 65536

/**
 * Line and column of UTF-8 byte offsets in `input` (C2-A-141: columns count
 * code points, lines end at `\n`). A leading byte-order mark takes bytes but
 * no column. Lookups resume from the last one or from a sparse checkpoint, so
 * many findings cost one pass and little memory.
 */
function positionScanner(input) {
  const mark = input.charCodeAt(0) === 0xfeff
  const checkpoints = [{ byte: mark ? 3 : 0, index: mark ? 1 : 0, line: 1, column: 1 }]
  let cursor = checkpoints[0]
  return (target) => {
    let at = cursor
    if (at.byte > target) {
      let low = 0
      let high = checkpoints.length - 1
      while (low < high) {
        const middle = (low + high + 1) >>> 1
        if (checkpoints[middle].byte <= target) low = middle
        else high = middle - 1
      }
      at = checkpoints[low]
    }
    let { byte, index, line, column } = at
    while (byte < target && index < input.length) {
      const code = input.codePointAt(index)
      index += code > 0xffff ? 2 : 1
      byte += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4
      if (code === 10) {
        line += 1
        column = 1
      } else {
        column += 1
      }
      if (byte >= checkpoints[checkpoints.length - 1].byte + CHECKPOINT_BYTES) checkpoints.push({ byte, index, line, column })
    }
    cursor = { byte, index, line, column }
    return { line, column }
  }
}
