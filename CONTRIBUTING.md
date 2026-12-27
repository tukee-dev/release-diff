# Contributing

Bug reports and small pull requests are welcome. For a larger change, open an issue first.

**Never attach real access logs.** They can contain IP addresses, customer paths and tokens.
Reproduce the problem with a few made-up lines, using addresses such as `192.0.2.1`.

Report a security problem privately to hello@tukee.dev, not in a public issue.

## Development

Node 22 or later. There are no dependencies to install.

```sh
npm test
```

This builds `dist/` and runs every test. Please keep these properties:

- No runtime dependencies, network requests, browser storage or telemetry.
- Paths stay hidden in exports unless the user opts in.
- The `release-diff/1` JSON schema and the exit codes stay compatible.

## Release

Set the version in `package.json`, merge, then push a matching tag such as `v0.1.0`. The
workflow tests the build and creates a draft release with both files and `SHA256SUMS`.
Review the draft before publishing it.

## The copy on tukee.dev

This repository is the source. The website keeps a copy, replaced from a clean checkout with:

```sh
npm run sync -- ../agency-site
npm run sync -- ../agency-site --check
```
