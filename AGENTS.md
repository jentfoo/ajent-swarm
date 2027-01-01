## Project Overview

ajent-swarm is a self-hosted, single-user web service for monitoring and driving local ajent
sessions from a desktop or phone. One Go binary serves a REST API plus one multiplexed WebSocket
behind unix-user auth, embeds a React frontend, and runs a persistent scheduler that launches
headless ajent runs on schedule. It supervises ajent sessions through their unix control sockets 
and consumes the published ajent module only, never carrying local ajent patches.

- Single static binary, CGO-free (pure-Go SQLite), frontend embedded via go:embed from
  `pkg/web/dist` (generated, never committed, a stub lets Go-only targets compile without node)
- State under `<ajent home>/swarm/`, one instance per state dir (flock)
- Children spawn in their own process group and outlive the service by default, re-adopted from
  persisted rows at startup

## Commands

The root `Makefile` is the only build file. Common targets:

- `make build` - builds `bin/ajent-swarm`, rebuilding the web dist first when web sources changed
- `make test` - hermetic Go unit tests (`go test -short ./...`)
- `make web-check` - frontend gate: dist build (tsc), vitest, eslint, prettier
- `make test-all` - full verification: race and cover Go tests plus frontend, integration, and
  e2e suites (integration needs a sibling ajent checkout at `../ajent`, e2e needs a one-time
  `cd web && pnpm exec playwright install chromium`)
- `make lint` - gofmt on changed Go files (rewrites the tree), golangci-lint, `GOOS=linux go vet`

CI runs lint and web-check, rejects any lint diff, and requires `go mod tidy` to leave
`go.mod`/`go.sum` untouched.

## Architecture

Entry points: `main.go` dispatches the `run`/`stop`/`status` subcommands (every knob is a flag
except `AJENT_SWARM_PASSWORD`), `pkg/app/serve.go` is the one wiring layer, and the frontend
starts at `web/src/main.tsx` → `App.tsx` → providers.

### Go backend (layered, no cycles)

- `pkg/app`: composition root and lifecycle. Adapts `*store.Store` onto fleet's persistence
  interfaces so fleet never imports store. Shutdown stops the scheduler before the fleet.
- `pkg/fleet`: the core. One actor goroutine per live (session, token) owns the reconciled view
  and all state changes cross its mailbox. Fail-open streaming: a slow subscriber loses its
  socket, never the session. Owns launch/stop, titles, parks, chains, groups, recovery (startup
  rebuild), and the attention ledger. A new actor verb needs a message type, a handler case, and
  a Manager wrapper.
- `pkg/sched`: one trigger goroutine fires due jobs through fleet's `Runner` interface. The job
  slot is claimed transactionally before launch so a restart never double-fires.
- `pkg/store`: SQLite persistence (leaf). One connection, WAL, embedded numbered migrations,
  error sentinels `ErrNotFound` and `ErrConflict`.
- `pkg/api`: HTTP surface. One route table in `handler.go` registers every endpoint. Errors use
  the `{error, message}` JSON envelope and clients branch on codes. `stream.go` is the WebSocket
  multiplexer.
- `pkg/auth`: one unix user with a bcrypt password, sha256-hashed `swt_` bearer tokens, session
  cookie. One-way bootstrap gate until the first password is set.
- Leaves: `pkg/logrotate`, `pkg/bounded`, `pkg/web` (serves the embedded SPA), `pkg/testutil`
  (isolates `AJENT_HOME`), `pkg/fleettest` (stub ajent control server for tests),
  `pkg/ajentconfig` (the one reader and writer of ajent's user config: the control-socket
  startup gate and the role model keys).

### Frontend (`web/`, Vite + React 19)

Folder-level import DAG, enforced by `eslint-plugin-boundaries` in `web/eslint.config.js`; module
cycles are rejected by madge (`pnpm cycles`, wired into `pnpm lint`). `src/api` is the only door
to the backend and its types mirror the Go wire structs. Each layer may import anything to its
left, never to its right:

```
lib → api → state → stream → ui → hooks ⇄ providers → session → workspace, jobs → shell → screens → mobile
```

- `lib/` is pure helpers, no React, no DOM state. `src/test/` may be imported by anyone, test
  files are exempt from the boundary rule.
- The only tolerated pair is `hooks/ ⇄ providers/`. `hooks/primitives/` is importable only from
  `ui/`, `hooks/`, `providers/` and below.
- One-of surfaces: `ui/PromptEditor.tsx` is the one prompt field behind every prompt surface,
  mount it rather than a bare textarea. `stream/swarmStream.ts` is the one refcounted
  multiplexed WebSocket. `derive.ts` builds the transcript blocks and
  `session/useTranscriptFind.ts` is the one find engine.
- Toasts come from `ToastProvider`/`useToastFn` context, never an `onToast` prop.
- `state/` module stores expose `resetForTest`, tests must call it when they seed storage.
- Desktop and mobile share session parts, only the chrome forks. Client-side validation mirrors
  but never overrides the server.

### Frontend styles (`web/src/styles/`)

`index.css` is the one entry and imports the section files in a fixed order the cascade depends
on, guarded by `styles/theme.test.ts`. Mobile-only rules live in `mobile.css`, responsive
overrides of shared components stay beside the component.

## Invariants

- On shutdown the scheduler stops before the fleet manager.
- The stream contract is transcribed exactly once, in `web/src/state/eventApplier.ts`. No second
  write path, no replay buffer.
- Timestamp units are mixed: unix seconds (jobs scheduling, users, auth) vs unix milliseconds
  (runs, chains, parks, acks).
- Run status strings in `store/jobs.go` are wire-visible and must stay stable.
- Constants and logic deliberately mirrored across packages or between Go and TS carry "keep in
  step" comments, update all copies together.
- Model output renders through the sanitizer with raw HTML disabled, the content is untrusted.

## Code Style

- Use `var` style for zero-value initialization: `var foo bool`, not `foo := false`. Applies to every type.
- Comments should be concise simple and short phrases rather than full sentences when possible
- Comments should only be added when they describe non-obvious context, not a single line of code
- Wrap comments at ~100 columns
- Godocs should only describe usage (the inputs and outputs), not how the function is implemented
- Follow existing naming conventions and neighboring code style

Frontend: Prettier enforces no semicolons at 100 columns. ESLint runs with
`--max-warnings 0`. TypeScript is strict with `noUnusedLocals`/`noUnusedParameters` and
`verbatimModuleSyntax`.

golangci-lint uses the v2 config (~30 linters), with `goconst` excluded in `_test.go`.

## Collection handling

Reach for stdlib `slices`/`maps`/`strings` and `github.com/go-analyze/bulk` before writing a manual loop. The patterns below come up often:

- **Clone a slice or map**: `slices.Clone(src)` / `maps.Clone(src)`.
- **Filter a slice (same element type, no transformation)**: `bulk.SliceFilter(predicate, s)`. Use `bulk.SliceFilterInPlace` when the caller doesn't reuse the input backing array. Use instead of `for _, v := range s { if cond { out = append(out, v) } }`.
- **Slice → map set**: `bulk.SliceToSet(s)` (returns `map[T]struct{}`). Membership tests use the comma-ok form: `if _, ok := set[k]; ok`.
- **Map → slice of keys / values**: `bulk.MapKeysSlice(m)` and `bulk.MapValuesSlice(m)`.
- **Membership check on a slice**: `slices.Contains(s, x)` for comparable element types, `slices.ContainsFunc(s, predicate)` for everything else.
- **Sort a slice with a custom comparator**: `slices.SortFunc(s, cmp)` / `slices.SortStableFunc(s, cmp)`. Use instead of `sort.Slice` / `sort.SliceStable`.

## Testing

Structure and conventions:

- One `_test.go` file per implementation file that requires testing
- One `func Test<FunctionName>` per target function, using table-driven tests or `t.Run` cases
- Test case names should be at most 3 to 5 words and in lower case with underscores
- Use `t.Parallel()` at test function start when no shared state, but not in the test cases
- Isolated temp directories via `t.TempDir()` when needed
- Context timeouts via `t.Context()` for tests with I/O
- Cleanup actions should be done with t.Cleanup, not defer

Assertions and validation:

- Assertions rely on `testify` (`require` for setup, `assert` for assertions)
- Don't include assertion messages unless the message provides context outside of the test point
- Do NOT use time.Sleep for tests, instead use require.Eventually or deterministic triggers
- Check returned errors with `require.NoError` / `assert.NoError` whenever `*testing.T` is in scope. Exceptions: `t.Cleanup` and goroutines.

Test helpers:

- `pkg/testutil.IsolateHome(t)` pins `AJENT_HOME` so tests never touch the real ajent home
- `web/src/test/mockWebSocket.ts` is the shared WebSocket test double
- `web/tests/setup.ts` fixes element geometry so the virtualizer is deterministic in jsdom
- `resetDrafts()` resets localStorage-backed state between tests

Verification:

- Verify with `make test-all` and `make lint` (frontend: `make web-check`) before considering a change complete
