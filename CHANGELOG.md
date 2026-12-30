# Changelog

## Unreleased

## 0.2.3 - 2026-12-31

### Breaking

- Node.js 20.19 or later is required, as in the Carve 0.2.4 engine. Update Node.js before you update the loader (#61).
- `carveOptions.strictLosses: true` fails the module when a render loses content. Before, the build passed with a warning and an empty page. Fix the source, or list the codes you accept in `carveOptions.allowLosses` (#57).
- `carveOptions.includes` is checked. An unknown field, or a limit above the engine's own such as `depth: 100`, had no effect before and now fails the build, also with `includes: false`. Remove the field or lower the value (#58, #60).
- A page expands at most 1,000 includes, refused ones counted too. Past the cap an include stays unexpanded, with a warning. Split a page that needs more (#62).

### Fixes

- Creating a missing include rebuilds the page, also when the include names a symlink to a file that does not exist yet. An include that exists but cannot be used, such as a binary file, rebuilds the page once it is fixed (#53, #60).
- Includes are read through webpack's input filesystem, so generated and overlaid files are included as they are imported (#55).
- The `source` export keeps a leading byte-order mark, and reported columns do not count it. A second mark is read as text. Columns in included files do not count the mark either (#56, #62).

### Improvements

- `carveOptions.includes` lowers the include limits `depth`, `bytes`, `count` and `maxDiagnostics` (#58, #62).
- With `lint: true`, the separator row of a pasted Markdown table is reported (`markdown-table-separator-row`). Set the rule to `'off'` in `lint.rules` to keep such rows (#62).
- Requires `@markup-carve/carve` 0.2.4, pinned to that version. `tableChart` draws charts from pipe tables, a quote in `"Note:"` closes correctly, and `parse5` 8.1.1 fixes GHSA-wp8c-jm64-5g84 (#61).

## 0.2.2 - 2026-12-19

### Fixes

- Report every occurrence of a repeated lint finding; a second `#123` in the same paragraph was dropped. Diagnostic lines and columns are found without rescanning the file for each warning (#50).
- Lint checks fragment links against the heading ids set by `carveOptions.headingIds`, so a link to a `lower` id the page renders is no longer reported as broken (#51).

### Improvements

- `lint.rules` maps rule ids to `'on'` or `'off'`, and `lint.platforms: ['github']` turns on the GitHub mention and issue-reference rules. A malformed `rules` value or an unknown rule fails the build. `enabledRules` keeps working (#50).
- Requires `@markup-carve/carve` 0.2.3. Eight style lint rules are now off unless `lint.rules` turns them on (#49).

## 0.2.1 - 2026-12-12

### Fixes

- Restore webpack and Next.js builds with the published Carve 0.2.1 engine by reading the renamed parse result tree. Require Carve 0.2.1 or later so older locked installs cannot fail with `CarveTreeError: /: not a tree` (#47).

## 0.2.0 - 2026-12-04

### Breaking

- The loader uses the Carve 0.2 public API, so `.crv` files are read as
  Carve 0.2. Includes, render losses, and lint findings use the 0.2
  diagnostics contract (#32, #34).
- `carveOptions.rawHtml` replaces `allowRawHtml`. Raw HTML remains disabled by
  default (#32).
- Requires the Carve 0.2 engine (`@markup-carve/carve` 0.2).

### Fixes

- The `frontmatter` export is read only from line 1; a later `---yaml` block
  stays page content, and a duplicate-id warning is reported once (#41).

### Added

- `upgradeHints: true` reports each distinct row of the engine's 0.1 to 0.2
  upgrade report as a warning with the row id and line (#38).
- Pages render the late Carve 0.2 syntax: leaf extension lines (`::youtube[ID]`), glued div names (`:::note`) and snippets (#41).

## [0.1.4] - 2026-11-12

### Added

- `lint` also takes an object with `enabledRules`, `ignoredFiles` and `hints`;
  advisory `Hint` findings (such as `thematic-break-spelling` on a `---` break)
  are dropped unless `hints: true` (#27).

### Changed

- Requires `@markup-carve/carve` 0.1.16 or later and Node.js 20 or later
  (#26, #27, #30).
- Lint rule `a11y/heading-jump` is no longer an alias; use
  `heading-level-skip`. The engine reports the old `|=>` cell alignment as
  `deprecated-cell-alignment` (write `|={>}`).

### Fixed

- A render loss inside an included file names that file (#26).

## [0.1.3] - 2026-10-23

### Added

- `lint: true` emits the engine's lint findings as webpack warnings, including
  findings in included files. Off by default (#23).
- An include directive can take one named region of a file, either Carve
  content or a source file included as a code block; the README documents the
  marker forms (#23).

### Changed

- Requires `@markup-carve/carve` 0.1.13 or later (#23).
- Include warnings carry their rule id, line and column, and name the included
  file when the failing directive sits in one rather than in the loaded
  document (#23).

## [0.1.2] - 2026-10-08

### Added

- A render loss the engine records is emitted as a webpack warning carrying its
  code and source position. Rendering went through `renderDocument` and
  `carveToHtml`, which return a string and drop the report, so a blanked
  `javascript:` destination, a flattened ruby annotation or a raw block for
  another format left no trace in the build log. Include warnings already left
  through `emitWarning`; these use the same channel (#16).

### Changed

- Tested against `@markup-carve/carve` 0.1.10. The declared range `^0.1.7`
  already resolved it, but the committed lockfile held 0.1.7, so CI had never
  run the engine a consumer installs. Three engine behaviors this loader reaches
  now have tests driven through a real webpack build: a case-only
  cross-reference stays literal, an include renames every colliding id rather
  than only a heading id, and a denied destination scheme is reported (#16).

## 0.1.1

- `{{ path }}` include directives now expand, resolved relative to the importing
  `.crv` file and contained to webpack's `rootContext`. Included files are
  registered as webpack dependencies. `includes: false` leaves them literal, and
  `includeRoot` sets another absolute containment root (#8).
- Requires `@markup-carve/carve` 0.1.7 (`^0.1.7`), the first release carrying
  contained include expansion (#10).

## 0.1.0

- Initial webpack 5 loader with a verified Next.js webpack example.
- `exports` names `./package.json`, so
  `require('@markup-carve/webpack-loader/package.json')` reads the installed
  version back (markup-carve/carve#1484).
