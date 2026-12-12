# ts-slopcop

Comment-only checker for JavaScript and TypeScript. It is additive to Biome: Biome owns formatting and structural line limits, ts-slopcop polices comments. The tool reports problems and never edits files. There is no fixer and no inline suppression.

## Requirements

- Node.js >= 22.18
- `@babel/parser` 8.1.7
- `tokenx` 2.3.0

## Install

1. Copy `scripts/ts-slopcop/` into the target repository.
2. Add the two dev dependencies: `npm install -D @babel/parser@8.1.7 tokenx@2.3.0`.
3. Copy `ts-slopcop.example.json` to the repository root as `ts-slopcop.json` and edit it.
4. Run `node scripts/ts-slopcop/cli.mjs`.

The tool has no build step. The engine and its tests stay inside the copied folder.

## Config

The config is strict JSON. Comments and trailing commas are errors. The default path is `ts-slopcop.json` in the current working directory. The tool does not search parent directories. `--config <path>` overrides the default path, and relative paths resolve from the current working directory.

Every top-level key is optional, but a config file is required. Unknown keys, rule IDs, levels, and flags are config errors and exit 2. The allowed top-level keys are `files`, `rules`, `limits`, `classify`, `patterns`, and `overrides`.

### files

`includes` and `excludes` are glob arrays matched with `path.matchesGlob`. Includes resolve from the config directory. Excluded paths win, including when an explicit path names one. Zero matched files is an error and exits 2. Paths given on the command line override `includes`.

### rules

Map of rule ID to `off`, `warn`, or `error`. Every listed ID needs a valid level; omitted IDs use the defaults below.

| ID | Unit | Default | Checks |
| --- | --- | --- | --- |
| `placement` | none | `error` | A prose comment must be a file header or an attached function header. |
| `file-header` | tokens | `error` | File header prose does not exceed `limits.fileHeaderTokens`. |
| `function-header` | tokens | `error` | Function header prose does not exceed `limits.functionHeaderTokens`. |
| `missing-function-header` | none | `off` | Every function has an attached comment header; directives do not count. |
| `budget` | tokens | `error` | Total prose does not exceed `limits.commentBudget`. |
| `header-lines` | lines | `off` | Non-empty comment lines in a header do not exceed `limits.headerLines`. |
| `comment-run` | lines | `off` | A run of comment-only lines does not exceed `limits.commentRunLines`. |
| `empty-jsdoc-tags` | none | `off` | A JSDoc tag must contain prose after its type and name. |
| `comment-width` | columns | `off` | A comment body line does not exceed `limits.commentWidth`. |

All prose caps count `tokenx` tokens. Structural caps count lines or columns. A value equal to the cap passes. A value above the cap fails.

The budget cap is `floor(base + ratio * codeTokens)`. `codeTokens` counts the source with every comment range replaced by spaces, so adding code raises the allowance.

### limits

| Key | Default | Used by |
| --- | --- | --- |
| `fileHeaderTokens` | `100` | `file-header` |
| `functionHeaderTokens` | `75` | `function-header` |
| `commentBudget.base` | `200` | `budget` |
| `commentBudget.ratio` | `0.27` | `budget` |
| `tagProseMinTokens` | `8` | `budget`, for tag prose |
| `headerLines` | `20` | `header-lines` |
| `commentRunLines` | `10` | `comment-run` |
| `commentWidth` | `80` | `comment-width` |

Every limit is a non-negative number. Tag prose counts toward the budget only when it is longer than `tagProseMinTokens`.

### classify

`directives` is an array of regex strings. A comment matching a directive is not counted as prose, so `@ts-expect-error` and `biome-ignore` lines do not consume the budget. `namedTags` lists JSDoc tags whose type and name prefixes are removed before prose is counted, for example `@param {string} name description` counts only `description`.

Defaults:

```json
{
  "directives": ["^[\\s*]*(?:@ts-[a-z-]+|biome-ignore(?:-all)?)\\b"],
  "namedTags": ["param", "property", "arg", "argument", "typedef"]
}
```

### patterns

Map of pattern ID to an entry:

```json
{
  "todo": {
    "pattern": "\\b(?:TODO|FIXME|XXX|HACK)\\b",
    "flags": "u",
    "level": "error",
    "message": "{match} in comment; fix it or delete the note"
  }
}
```

- `pattern` is a non-empty regex source.
- `flags` must match `/^[uims]*$/` and defaults to `u`.
- `level` is `off`, `warn`, or `error`.
- `message` is non-empty. `{match}` is replaced with the matched text.
- Pattern IDs match `/^[A-Za-z0-9][A-Za-z0-9._-]*$/`.

A new ID requires all of `pattern`, `level`, and `message`. An existing ID may be partially overridden, including changing only `level` to disable a default. Diagnostics use the ID `patterns.<id>`. `off` entries are not compiled.

The defaults are `em-dash`, `todo`, and `file-path` at `error`. The example config also carries `slop-phrases`, `banner`, and `commented-out-code` at `off`.

### overrides

An array applied in array order to each file whose path matches `includes`. Later overrides win. Every override requires a non-empty `includes` glob array. Optional keys are `rules`, `limits`, `classify`, `patterns`, and `reason`. `reason` is a string for maintainers and has no effect. `files` is not allowed.

Objects deep-merge, arrays replace, and later leaves win. Overrides may change only pattern IDs that exist in the base config: the defaults plus the root `patterns` section. A new pattern belongs in the root config, and an override that introduces one is a config error.

Use an override for a directory with different needs, for example a test tree with shorter headers and a smaller budget.

## CLI

```
node scripts/ts-slopcop/cli.mjs [options] [paths...]
```

- `paths` limit the run to files or directories. Explicit paths override `includes`, but config `excludes` still skip them; directories are scanned recursively.
- `--config <path>` reads another config.
- `--all` prints every violation instead of the first 10 per ID per file.
- `--error-on-warnings` exits 1 when warnings are present.
- `--help` prints usage and exits 0.

Supported extensions: `.js`, `.mjs`, `.cjs`, `.jsx`, `.ts`, `.mts`, `.cts`, `.tsx`.

## Output

Each diagnostic is one line on stdout:

```
path:line:column level [id] message
```

Paths are relative to the config directory and use `/`. Line and column are 1-based. By default the tool prints at most 10 violations per ID per file, then a line naming `--all`.

A parse error prints one line and the run continues. An unreadable file prints one line. An unexpected error prints one line and writes the raw stack to `os.tmpdir()/ts-slopcop-<pid>.log`.

Diagnostics go to stdout. The summary goes to stderr. A clean run prints `ts-slopcop: passed (N files)` to stdout.

## Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Clean, or warnings only. |
| `1` | Violations, parse errors, or unreadable files. |
| `2` | Config error, usage error, no matched files, or a missing explicit path. |

`--error-on-warnings` turns any warning into exit 1. `--help` always exits 0.

## Wiring

Add the tool to the project check after Biome and before the type check:

```json
{
  "scripts": {
    "slopcop": "node scripts/ts-slopcop/cli.mjs",
    "check": "npx biome check . && node scripts/ts-slopcop/cli.mjs && npx tsc --noEmit"
  }
}
```

Use the same command in a pre-commit hook and run it without paths so the full config applies. The tool holds no state and exits non-zero on violations, which stops the hook.
