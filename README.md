# @markup-carve/webpack-loader

[![CI](https://img.shields.io/github/actions/workflow/status/markup-carve/webpack-loader-carve/ci.yml?branch=main&label=CI)](https://github.com/markup-carve/webpack-loader-carve/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@markup-carve/webpack-loader)](https://www.npmjs.com/package/@markup-carve/webpack-loader)
[![License](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

A webpack 5 loader for importing [Carve](https://markup-carve.github.io/carve/)
markup as build-time-rendered HTML. It is also the supported bridge for Next.js
projects that use webpack.

## Install

```bash
npm install @markup-carve/webpack-loader
```

## Webpack

```js
export default {
  module: {
    rules: [
      { test: /\.crv$/, use: ['@markup-carve/webpack-loader'] },
    ],
  },
}
```

```js
import html, { source, frontmatter } from './document.crv'
```

The default export and named `html` export contain rendered HTML. `source`
contains the original document and `frontmatter` contains Carve's raw
`{format, content}` metadata object (or `null`). In Carve 0.2, frontmatter is
read from the document tree's `frontmatter` node. A `---` on the first line with
no closing `---` opens frontmatter to the end of the file, so start a document
with `***` when you mean a thematic break. Rendering happens during the build;
the Carve engine is not sent to the browser.

Options are passed under `carveOptions`:

```js
{ test: /\.crv$/, use: [{
  loader: '@markup-carve/webpack-loader',
  options: { carveOptions: { rawHtml: false } },
}] }
```

## Next.js

Add the same rule in `next.config.mjs`:

```js
export default {
  webpack(config) {
    config.module.rules.push({
      test: /\.crv$/,
      use: ['@markup-carve/webpack-loader'],
    })
    return config
  },
}
```

The loader expands `{{ path }}` directives by default through the Carve 0.2
include resolver. Paths resolve relative to the importing `.crv` file and cannot
escape webpack's `rootContext`. Set `includes: false` to leave directives
literal, or set `includeRoot` to another
absolute containment root. Included files are registered as webpack
dependencies and trigger rebuilds when they change. So does a missing file
inside the root when it is created, also when the include names a symlink to it.
They are read through webpack's input filesystem, so generated or overlaid files
are included as they are imported.

`carveOptions.includes` lowers the engine's include limits: `depth` (nesting,
16), `bytes` (total size of the included texts, 8388608), `count` (includes in
one page, refused ones too, 1000) and `maxDiagnostics` (reported include
failures, 100). Any other field or a higher value fails the build, also with
`includes: false`:

```js
options: { carveOptions: { includes: { depth: 4 } } }
```

A directive can take one named region of a file instead of the whole file. In
a Carve file the region sits between `%% #region intro` and `%% #endregion`. A
source file can be included as a code block, with region markers in its own
comment syntax (`// #region demo` ... `// #endregion`):

```text
{{ shared.crv @region:intro }}
{{ src/example.ts @region:demo @code:ts }}
```

A missing or unpaired region is reported as a webpack warning.

A CSV or TSV include marked `{table}` becomes a table. `@rows:N-M` selects
records (counted from 1, header included) and `@cols` picks and orders columns
by header name:

```text
{table}
{{ prices.csv @code:csv @rows:1-10 @cols:"Item,Price" }}
```

Parse diagnostics and render losses (a blanked `javascript:` link, a dropped raw
block) are emitted as webpack warnings. A failed include reports its cause and
the resulting render loss. With `carveOptions.strictLosses: true` a render loss
fails the module instead; codes in `carveOptions.allowLosses` stay allowed.

Set `lint: true` to also emit the engine's lint findings, such as a link to a
fragment no heading defines or a reference link with no definition. Findings
and render losses in included files name that file:

```js
{ loader: '@markup-carve/webpack-loader', options: { lint: true } }
```

`lint` also takes an object:

- `rules` maps a rule id to `'on'` or `'off'`, as the engine's `lint` reads it.
  An unknown rule id fails the build.
- `enabledRules` is a list of rule ids to turn on. It is kept from 0.1 and wins
  over an `'off'` for the same rule in `rules`.
- `platforms` turns on the rules for a target platform. The one platform is
  `github`, which reports `@name` mentions (`platform-mention-token`) and
  `#123` issue references (`platform-issue-reference`) that GitHub would link.
- `ignoredFiles` skips files (paths relative to webpack's `rootContext`).
- `hints: true` adds `Hint` findings such as an inline attribute that attaches
  to nothing, which are left out by default.

```js
options: {
  lint: {
    rules: {'heading-marker-mixed': 'on', 'broken-fragment-link': 'off'},
    enabledRules: ['non-descriptive-link-text'],
    platforms: ['github'],
    ignoredFiles: ['content/vendor/legacy.crv'],
    hints: true,
  },
}
```

Since Carve 0.2.3, eight style rules are off unless `rules` turns them on:
`block-opener-overindented`, `fence-closer-indented`,
`figure-group-single-panel`, `heading-marker-mixed`,
`list-item-block-overindented`, `plus-attach`,
`slash-emphasis-across-lines`, and `table-column-arity`. `lint: true` does not
report them. Some of them, such as `heading-marker-mixed`, are hints and also
need `hints: true`.

The loader requires the published `@markup-carve/carve` 0.2.4 engine or later. It imports the
package root and its `node` entry, plus the `upgrade` entry when
`upgradeHints` is on. Node.js 20.19 or later is required.

Then render an import from a Server Component:

```jsx
import html from './welcome.crv'

export default function Page() {
  return <article dangerouslySetInnerHTML={{__html: html}} />
}
```

Next.js 16 uses Turbopack by default. Run `next dev --webpack` and
`next build --webpack` with this configuration. Turbopack accepts a subset of
webpack loaders, but this package only claims the webpack path until its ESM
dependency loading has been verified in Turbopack itself.

Raw HTML is disabled by default. Set `carveOptions.rawHtml: true` only for
trusted authors; the engine's default URL policy still denies unsafe schemes.
Use `carveOptions.urlPolicy` to supply an explicit scheme allow or deny list.
Carve 0.2 extension definitions go in `carveOptions.extensions`, with their
HTML renderers in `carveOptions.renderers`; the extension API is provisional.
React's `dangerouslySetInnerHTML` does not sanitize.

## Carve 0.1 sources

A project moving from Carve 0.1 can set `upgradeHints: true`. The loader then
runs the engine's 0.1 to 0.2 upgrade (`@markup-carve/carve/upgrade`) on each
document and emits one webpack warning per distinct row of its report:

```js
{ loader: '@markup-carve/webpack-loader', options: { upgradeHints: true } }
```

```text
Carve 0.1 source: bare underline put in braces [U-065] (line 4)
```

Rows such as `U-021` (a one-item loose list turns tight) need a person and
rewrite nothing; they are reported too. The loader still renders the file as
written. Run `carve upgrade` on the source to apply the rewrites, then turn the
option off: the upgrade reads every input as 0.1 and on a 0.2 document would,
for example, escape a `=` heading. Included files are not checked: the upgrade
reads one document at a time, and an include may be code or CSV. `carve upgrade`
over the source tree covers them. Default `false`.

## TypeScript

```ts
declare module '*.crv' {
  export const source: string
  export const html: string
  export const frontmatter: {format: string; content: string} | null
  const value: string
  export default value
}
```
