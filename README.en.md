<p align="center">
  <img src="assets/icon/icon-128.png" width="112" alt="dsh-download-nexus" />
</p>

<h1 align="center">dsh-download-nexus</h1>

<p align="center">
  <strong>Unified download entry for DSH: Motrix · Direct · yt-dlp · Hugging Face</strong><br/>
  <sub>A download plugin for DeepSeek Harness: one <code>download</code> tool picks the engine by target, and all four engines share a single background task runtime. It also blocks agents from quietly writing files with <code>curl -o</code>.</sub>
</p>

<p align="center">
  <img alt="version" src="https://img.shields.io/badge/version-0.7.0-6f5bd6?style=flat-square" />
  <img alt="license" src="https://img.shields.io/badge/license-MIT-3da639?style=flat-square" />
  <img alt="tests" src="https://img.shields.io/badge/tests-575%2F575-36c78e?style=flat-square" />
  <img alt="engines" src="https://img.shields.io/badge/engines-4-66b9f7?style=flat-square" />
  <img alt="platform" src="https://img.shields.io/badge/DeepSeek_Harness-plugin-8b5cf6?style=flat-square" />
</p>

<p align="center">
  <a href="#installation">Installation</a> ·
  <a href="#quick-usage">Quick usage</a> ·
  <a href="#engine-routing">Engine routing</a> ·
  <a href="#operations-center">Operations Center</a> ·
  <a href="#persistence-and-reload">Persistence and reload</a> ·
  <a href="#configuration">Configuration</a> ·
  <a href="#security-boundaries">Security boundaries</a> ·
  <a href="#known-limitations">Known limitations</a> ·
</p>

> 中文版（主页）：[README.md](README.md)

---

The unified download entry point for DSH (DeepSeek Harness). Version 0.7.0 routes Direct, Motrix, yt-dlp and Hugging Face through one background task runtime: every engine returns a stable `task_ref` first, queued tasks stay queryable and cancellable, task state and recovery data live in a durable ledger, and a dedicated Operations Center surfaces it all.

![Operations overview](docs/screenshots/overview.png)

![Engine observation and queue](docs/screenshots/cover.png)

## What 0.7.0 adds

- **One runtime for four engines** — Direct / Motrix / yt-dlp / Hugging Face share the same queue, leases, state machine and error semantics; you can query or cancel while a task is still waiting in line.
- **Durable ledger and recovery** — the official host `storageDomain` unit (`download_nexus/version=1`) is preferred, with a local fallback only when no suitable service exists; after a reload the plugin reconciles by known native ID and marks real loss explicitly instead of silently resubmitting.
- **Independent Operations Center** — overview, live tasks, history and diagnostics views showing real progress, bytes, speed, ETA, allowed actions and error hints; the original five configuration tabs are preserved as-is.
- **Integrity** — Direct supports a strict `expected_sha256`: it records `verifying` durably, hashes the actually opened file handle, then publishes the file atomically. A mismatch never publishes and never retries blindly.
- **Reliable resume** — after a broken stream, Range continuation is attempted only inside the same worker and only when the effective URL, a trustworthy validator (ETag / Last-Modified) and the plugin's own part identity all agree; otherwise the transfer restarts safely.
- **Bounded retries** — only clearly transient network errors and HTTP 408/429/500/502/503/504 are retried, at most 3 download attempts (Range recovery and full restart share one budget), exponential backoff with bounded jitter and `Retry-After` honored.
- **Execution boundaries** — per-hop SSRF / DNS / egress policy, sensitive header stripping, allowed-root and link checks, size budgets, watchdog and the shell download guard all remain in place.

## Installation

The plugin ships as a tarball installed into a DSH profile; at runtime it no longer depends on the source tree.

```bash
npm pack --pack-destination "/absolute/path/to/artifacts"
dsh plugin --help          # check the current CLI's profile and pnpm pass-through options first
```

Verify the CLI help, the pnpm add help and the target profile before installing; use a fresh dedicated profile for a first trial. The plugin requires no extra or upgraded host.

## Quick usage

Default tool names are `download`, `download_status`, `download_control`, `download_doctor` and `motrix_provision`; a configured `toolPrefix` is prepended to all of them. Replace URL, SAVE_DIR, TASK_REF and SHA256_64_HEX with real values; `save_dir` must be an absolute path inside an allowed root.

```text
download(url="https://example.org/file.zip", save_dir="SAVE_DIR", wait_seconds=0)
download_status(task_ref="TASK_REF", wait_seconds=30)
download_control(task_ref="TASK_REF", action="cancel")
download_doctor(verbose=false)
```

- `download` returns the stable `task_ref` issued by this plugin; queued tasks are queryable and cancellable too. `wait_seconds` defaults to 0, a positive value only bounds this wait, and a wait timeout never cancels the background task.
- `download_status` queries a single task by `task_ref`; omitting it lists only the current Agent Session's tasks.
- `download_control` performs pause / resume / cancel / purge according to the real `allowed_actions`; `purge` requires `confirm=true`.
- `download_doctor` is a read-only check of engines, proxy, bridge, mirrors and package-manager registries.
- `motrix_provision` keeps the existing Motrix detection, pinned-version provisioning and recovery flow.

Cancel keeps already published files; `purge` is destructive and only offered for tasks that support it. CLI and Direct background tasks are cancellable. Pause / resume appear only where the capability really exists — an engine-level checkpoint is not a user-facing resume.

## Engine routing

| Target or argument | Automatic routing and boundaries |
|---|---|
| Plain HTTP(S) file | Motrix when available, otherwise Direct; an explicit engine never falls back to another |
| Plain HTTP(S) file + expected_sha256 | Direct on the first attempt; nothing is submitted to another engine first |
| magnet / .torrent | Motrix only; an unreachable bridge is reported as engine unavailable |
| Video pages | yt-dlp; supports quality, format, subtitles, playlist |
| Hugging Face repos | hf CLI; supports repo_type, revision, include and fetches only what is needed |
| GitHub release / archive / raw files | Direct file URLs work; the GitHub mirror is off by default, enable per call with `github_mirror=true` |
| GitHub repo pages, package-manager resources | E_UNSUPPORTED; package managers are diagnosed read-only |

When a submission result is unknown the task stays `submission_unknown` — no automatic resubmit, no engine switch. An explicit engine never silently hands over to another engine either, to avoid duplicate downloads. Non-HTTP(S) transports such as FTP rely on Motrix; the bundled Direct engine does not promise FTP support.

## Operations Center

The top-level "Download" entry and the plugin detail page share one surface: the original five configuration categories (overview, download, policy, engines, security) are preserved, and three Operations views are added — overview, live tasks, history and diagnostics.

- Shows task state, real progress / bytes / speed / ETA, path, error and allowed actions, with engine, state and creation-time filters plus bounded pagination.
- Unknown metrics render as unknown while real zeros are preserved; the total speed comes from the current task cache and carries a sampling time and staleness flag — it is not NIC bandwidth.
- Engine health, global queue capacity and recovery debt are listed separately; resource figures describe host process memory, and CPU is not collected yet.
- The browser side uses the formally authenticated owner identity, while Agent tools stay Session-isolated.
- The task route `/api/dsh-download-nexus/tasks` enforces strict Origin / Host / Fetch Metadata, action, confirmation and body checks on writes. When a POST response is unknown the client only re-reads via GET and keeps a manual lock; actions are never replayed automatically.

## Persistence and reload

- The ledger prefers the official host `storageDomain` (single `download_nexus/version=1` snapshot); an independent local fallback is only chosen when no suitable service exists at initialization.
- A damaged backend, a version mismatch or an unknown write outcome preserves the original artifact and reports an explicit error instead of silently switching databases.
- Downloads stay closed until the ledger is loaded, schema-validated and recovery has finished; intent is saved before any external submission.
- After a reload only known native IDs are queried and reconciled, never resubmitted. A known ID that is definitively missing is durably marked `interrupted / needs_confirmation / native_gone`.
- The ledger uses an allowlist: no Authorization headers, cookies, browser credentials, Motrix localToken, tokens, credential-bearing URLs or raw stderr are stored.
- On unload, admission stops, queued work is cancelled, owned streams and processes are notified, real I/O and `child.close` are awaited, and only then are the store saved and closed. User files, the ledger and external Motrix tasks are never removed implicitly.

## Configuration

Configuration drafts are saved through the host settings schema / revision; `cordis.patch.yml` replaces the whole `config` block rather than deep-merging. Replace directory examples with paths that really exist.

```yaml
config:
  toolPrefix: ''
  defaultSaveDir: 'C:/Downloads'
  allowedRoots:
    - 'C:/Downloads'
  connections: 16
  maxBytes: 21474836480
  allowExecutable: false
  allowShell: false
  guardFailClosed: true
  allowBrowserCookies: false
  useHfMirror: false
```

`allowedRoots` is validated through realpath; directory traversal, UNC paths, device / ADS paths and disallowed links are rejected. GitHub / HF mirrors stay off unless explicitly enabled in the configuration, and enabling them strips related credentials; browser cookies are off by default; package-manager diagnostics only read existing registries and never change global pip / npm / cargo configuration.

## Security boundaries

Per-hop SSRF / DNS / egress policy, sensitive header stripping, allowed-root and link checks, size budgets, watchdog, task ownership and the shell download guard are all preserved; every Direct retry or resume re-applies the same policy. Direct re-checks socket.remoteAddress for direct connections, while proxies and Motrix / external CLIs connect on their own and are not covered by Direct's guarantee. Motrix auto-provisioning keeps the pinned official package with hash verification, protection of an existing install or running process, and explicit confirmation; 0.7.0 never upgrades the engine or overwrites a running Motrix.

## Compatibility

- The compatibility target is DSH 0.2.2-rc.1 (verified against pinned official API sources); the host actually used for 0.7.0 development and acceptance is 0.2.2-rc.5.
- The plugin requires no extra or upgraded host and introduces no new runtime dependency.

## Verification status

- Full suite (`npm test`): 575 tests / 574 passed / 0 failed / 1 skipped (a pre-existing host symlink permission limit), exit code 0.
- Phases were independently accepted: P0 baseline audit, P1 unified runtime, P2 durable ledger and recovery, P3 Operations Center, P4 integrity, resume and retry — each with two-axis independent review (standards / spec).
- Official storage / Cordis module smoke, an isolated profile installation and a real desktop profile installation are all recorded in the delivery report.

## Known limitations

- **Unknown submission without a native ID** — when a Motrix submission response is lost and no native ID was obtained, the task stays `submission_unknown`; it is not resubmitted and not adopted by a similar task. Deterministic read-only reconciliation / ownership binding is not implemented yet (internal item R09).
- **Real Motrix bridge** — the bridge was not reachable in the development environment, so that path is covered by controlled fixtures and read-only protocol research; fixtures were not passed off as a live check.
- **Upstream stream / service errors** — the HTTP/2 stream failed and service temporarily unavailable errors were diagnosed read-only; the root cause was not determined and no causal link to this plugin was established, so no fix is claimed here.
- Host rc.1 was never run live, and live hf / yt-dlp downloads were out of scope for this acceptance.

## Documentation

The design and acceptance documents for 0.7.0 live in [`docs/0.7.0/`](docs/0.7.0):

- [architecture.md](docs/0.7.0/architecture.md) — module boundaries, engine interface and runtime structure
- [state-machine.md](docs/0.7.0/state-machine.md) — task state machine and allowed actions
- [persistence-recovery.md](docs/0.7.0/persistence-recovery.md) — ledger format, reload recovery and reconciliation rules
- [engine-contract.md](docs/0.7.0/engine-contract.md) — the unified contract across four engines
- [operations-center.md](docs/0.7.0/operations-center.md) — Operations Center data semantics and interaction
- [security-audit.md](docs/0.7.0/security-audit.md) — security boundary audit
- [test-report.md](docs/0.7.0/test-report.md) — test and acceptance evidence
- [acceptance-matrix.md](docs/0.7.0/acceptance-matrix.md) — requirement items mapped to acceptance status
- [known-limitations.md](docs/0.7.0/known-limitations.md) — known limitations and follow-ups
- [host-compatibility.md](docs/0.7.0/host-compatibility.md) — supported host version range
- [release-acceptance.md](docs/0.7.0/release-acceptance.md) — packaging and release acceptance record

## License

MIT, keeping the existing repository / homepage / bugs metadata. See [LICENSE](LICENSE) and the [CHANGELOG](CHANGELOG.md).