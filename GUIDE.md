# Release Diff

An on-demand check of production HTTP behavior, rather than a source-code diff. A healthy homepage
can coexist with an error on a particular checkout endpoint or a broken asset path.
The comparison highlights where to investigate and leaves a short report for the client.

## Show it in 60 seconds

Open `/tools/release-diff` and select **5xx**. Open **POST /checkout/payment**.
In the synthetic example, 107 of 588 later requests return server errors, up from
zero of 588. There is no conversion or financial data in these logs. A retry can
generate more than one request.

Choose **Export report**. Add the agency name and one concrete next step. Save
a self-contained HTML handout, print it locally to PDF, copy a short summary,
or export the full affected route list to CSV. The type switch applies to all
exports. Search and table filters affect the screen only. The handout covers the
first eight affected routes, the summary the first three. For detailed triage,
open an individual route to copy an issue including the path.

## Use it on a project

1. Use authorized, immutable log extracts from **one host and one logging layer**.
   Compare similar durations with similar traffic. Avoid mixing a reverse proxy
   and the backend. A CDN may hide some requests from origin logs.
2. Select two files in time order, or one file with a deployment timestamp in UTC.
   Pasted lines also require UTC. Select **Save offline** before importing if you
   want to disconnect first. The downloaded app starts with example data.
3. Check skipped lines, the time windows and the bot filter. For small samples
   inspect counts first. Click the coverage line for data-quality details.
   Warnings for more than a 2× difference in observed spans or request counts are
   prompts to review the extracts, not evidence that the comparison is invalid.
4. Review the first increase with engineering. Check application logs, links or
   asset paths as appropriate. Confirm the issue in staging. Re-run after the
   change on comparable windows. Only report an improvement if traffic returned.
5. Export the summary, then clear the tab. Review titles, comments and paths for
   personal data before sharing. Downloads and clipboard contents survive a reset.

The app reads files in a browser worker. There is no log API, browser storage,
tracking script or active request to a customer URL. Only use logs you can
process locally. Restrict clipboard and report access as for any business data.

## Server-side use

Run from the repository with Node 22+. First run `npm run build`. You can copy
`dist/release-diff.mjs` to another host. No package install is needed.
Set the output location to a private directory outside the web root.

```sh
node dist/release-diff.mjs --demo
node dist/release-diff.mjs before.log.gz after.log --html > review.html
node dist/release-diff.mjs access.log --split 2026-10-08T14:00:00Z --json
```

The two inputs must stay unchanged during both passes. Use log rotation snapshots.
`--paths` exposes the method and path in the report. The default uses numbered
routes. `--include-bots` disables the heuristic. JSON rates are fractions. A
missing denominator produces null. Exit 2 means invalid input. With no threshold a complete run
exits 0 even when error rates increase. Use --metric 5xx --fail-on-pp 0.5
to exit 1 when the aggregate server error rate rises by at least 0.5 percentage
points. A threshold requires 100 or more requests per window, chronological
windows and no skipped invalid lines. Add --max-skipped-pct 1 to accept up to 1%
of unparsed lines, such as scanner noise. Use --markdown for a CI summary. Define an appropriate review threshold
for each site before using this as an automated release decision.
The threshold evaluates the aggregate rate, not every route. A passed threshold
can coexist with worsening individual routes. The text, Markdown and HTML
reports distinguish aggregate threshold results from route evidence.

## Assumptions and limits

- UTF-8 Common or Combined access log, standard bracketed timestamp with offset,
  quoted HTTP request starting with a method and origin path, status and byte count.
  Extra trailing fields are ignored. Separate unsupported formats before comparison.
- 64 MiB per file before and after gzip expansion, 32,768 characters per line,
  50,000 distinct method/path pairs across both inputs, 4 million characters per
  paste. Gzip requires browser support for DecompressionStream.
- Grouping is by method and exact path with query and fragment removed. No
  decoding or heuristic merging of IDs. A path can still carry sensitive values.
  A user agent keyword match can miss bots or remove legitimate requests.
- Each chart half divides the observed time range into 24 bins. The bars show
  the fraction of requests returning the selected status class. Zero and empty
  bins both have no visible bar. Hover for counts.
- All errors means 404 and 500–599. Rates use every parsed, included request in
  the same scope. The table ranks by the later request count multiplied by the
  change in error rate. Missing traffic on either side cannot establish a change.
  New errors include single events. Check the sample size before escalating.
- No visibility into silent failures reported with HTTP 200, client JavaScript,
  payment settlement, queues or order fulfilment. The tool does not verify a
  successful transaction or determine the cause of an incident.
