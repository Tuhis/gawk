# tools/staticcheck

Pins [staticcheck](https://staticcheck.dev) for every Go module's CI job
(`.github/actions/staticcheck`). It is a module of its own so the version
lives in a `go.mod` that Renovate's gomod manager bumps like any other
dependency (`renovate.json5` re-enables it, since a `tool` dependency's
require line carries `// indirect`, which Renovate skips by default). No
gawk module requires it, so it never enters a shipped graph or the notices.

Run it in any module:

```sh
cd gawk-server && "$(go -C ../tools/staticcheck tool -n staticcheck)" ./...
```

`go tool -n` builds the pinned binary (cached in GOCACHE) and prints its
path; staticcheck then runs in the directory you started in. Don't shorten
it to `go -C ../tools/staticcheck tool staticcheck ./...`: `-C` moves the
tool too, so it checks this empty module and exits 0 with a warning.

`gawk-telemetry` checks both builds at once, so code only the `duckdb` build
uses is not reported as unused:

```sh
cd gawk-telemetry && printf 'default:\nduckdb: -tags=duckdb\n' | \
  CGO_ENABLED=1 "$(go -C ../tools/staticcheck tool -n staticcheck)" -matrix ./...
```
