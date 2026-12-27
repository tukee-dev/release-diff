# Release Diff

**Compare production HTTP behavior before and after a deployment.**

Git diff shows what changed in your source code. Release Diff shows where HTTP errors appeared
or worsened after a deployment. It compares two windows of Nginx or Apache access logs, ranks
affected routes and produces a short report you can hand to a client.

No repository access, source code, account, agent or AI service required. It is an on-demand
release check, not a monitoring platform or root-cause detector.

**[Try the demo](https://tukee.dev/tools/release-diff)** · [Sample report](https://tukee.dev/tools/release-diff/report) · [Guide and limits](GUIDE.md)

![Release Diff with sample data: the error rate rises from 0.43% to 2.60% after a deploy](docs/screenshot.jpg)

## Quick start

Needs Node 22 or later. Download `release-diff.mjs` and `SHA256SUMS` from the
[latest release](https://github.com/tukee-dev/release-diff/releases/latest), then:

```sh
sha256sum --check --ignore-missing SHA256SUMS
node release-diff.mjs --demo
node release-diff.mjs before.log.gz after.log
node release-diff.mjs access.log --split 2026-10-08T14:00:00Z --html > review.html
```

On macOS, use `shasum -a 256` in place of `sha256sum`.

Prefer a browser? Download `release-diff.html` and open it. It works offline.

To build both files yourself, clone the repository and run `npm test`. They appear in `dist/`.

## Your logs stay with you

Check it rather than trust it:

- The CLI is one readable file with no dependencies. It imports only Node built-ins and opens no connections.
- The browser app sets `connect-src 'none'`, so the browser blocks its requests. Disconnect from the network and it still works.
- There is no account, telemetry or browser storage.
- Reports replace paths with route numbers. `--paths` includes them. Query strings are always removed.

Counts, methods and time windows remain in reports. Treat them as business data.
Use `--paths` to see actual routes in a local report; omit it when sharing unless you have
reviewed the paths for sensitive information.

## Use it in CI

```sh
node release-diff.mjs before.log after.log --metric 5xx --fail-on-pp 0.5 --max-skipped-pct 1 --markdown
```

This fails when the overall 5xx rate rises by at least 0.5 **percentage points**, for example
from 0.2% to 0.7%.

| Exit | Meaning |
| --- | --- |
| 0 | Report ready. Threshold passed or not set |
| 1 | The rate rose by at least the threshold. The report is still written |
| 2 | Invalid input or an inconclusive check. See stderr |

With a threshold, overlapping windows, too many unparsed lines or fewer than 100 requests in a
window give exit 2. Public servers log malformed requests from scanners, so `--max-skipped-pct 1`
accepts up to 1% of unparsed lines. The default is 0. Reports always show how many were skipped.
The threshold checks the overall rate only. A passing threshold can coexist with a regression
on an individual route; always review route findings. GitHub Actions, on a private runner that
already has the log extracts:

```yaml
- name: Compare release windows
  shell: bash
  run: |
    node release-diff.mjs "$BEFORE" "$AFTER" --metric 5xx --markdown --fail-on-pp 0.5 --max-skipped-pct 1 >> "$GITHUB_STEP_SUMMARY"
```

`--json` prints the `release-diff/1` schema. Run `--help` for all options.

## Limits

- Common or Combined log format, one host per file, up to 64 MiB uncompressed. Lines that start with a virtual host name are not supported yet.
- Compare windows of similar length and traffic. A CDN can hide requests from origin logs.
  Reports warn if observed time spans or request counts differ by more than 2×. This is a
  review prompt, not proof of unreliable data or a CI gate.
- A higher error rate does not prove the deploy caused it, and requests are not lost orders.

The [guide](GUIDE.md) covers the method and assumptions in full.

## Need help with a release?

[Tukee](https://tukee.dev) can help investigate regressions, integrate this check into your
deployment pipeline, or set up continuous dashboards and alerts using your existing monitoring.
Start with a description or a reviewed, sanitized report — no raw logs or source code needed
for the initial conversation. If an investigation needs access, agree on the scope and use
read-only, least-privilege access where possible.

[Tell us about your release](https://tukee.dev/contact?tool=release-diff).

## License

[MIT](LICENSE). Bug reports and small pull requests are welcome, see [CONTRIBUTING](CONTRIBUTING.md).
