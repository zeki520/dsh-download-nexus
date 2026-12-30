<p align="center"><img src="assets/icon/icon-128.png" width="84" alt="Download Nexus"></p>
<h1 align="center">DSH Download Nexus</h1>
<p align="center">Start downloads in DeepSeek Harness, track progress, and pick up after a restart.</p>
<p align="center"><a href="README.md">简体中文</a> · <b>English</b> · <a href="https://github.com/zeki520/dsh-download-nexus/releases/tag/v0.9.0">v0.9.0 release notes</a> · <a href="LICENSE">MIT</a></p>

Paste a link in the Downloads tab or ask your agent to fetch a file. Both routes put the job in the same queue. You can leave the conversation while the download continues in the background as long as DSH stays running.

**[Download the package](https://github.com/zeki520/dsh-download-nexus/releases/download/v0.9.0/dsh-download-nexus-0.9.0.tgz)** · [Choose an engine](#choose-an-engine) · [Batch downloads](#batch-downloads) · [Pause and resume](#pause-and-resume) · [Changelog](CHANGELOG.md)

![Download Center showing progress, transfer speeds, paused jobs and a job awaiting confirmation](assets/overview-090.png)

*The preview uses sample jobs. Each row offers the actions supported by the engine and the current job state.*

## Install and start a download

Verified to load on Windows with DeepSeek Harness 0.2.2-rc.5. The built-in Direct engine handles ordinary HTTP(S) files without Motrix.

1. Download the package above and open a terminal in its directory. Replace `desktop` if you use a different DSH profile.
2. Run the command below, then fully quit and restart DSH.

```powershell
dsh plugin --profile desktop add ./dsh-download-nexus-0.9.0.tgz --ignore-scripts
```

3. Open **Downloads → Download Policy** and check the default folder and allowed directories. Save any changes and restart DSH.
4. Open **Download Center → New Download** and paste a direct file URL. For pause, resume and rate limits, choose **Direct** in Advanced Options.

You can also ask your agent to “Download this link with Direct to my default download folder and give me the task reference.” The agent can use the reference to check progress and report the final path.

> Before upgrading, let active jobs finish and back up your profile and task data. Earlier releases did not create the new checkpoints. Older readers may reject a ledger containing aria2 entries, so avoid downgrading in place.

## Choose an engine

| Resource or goal | Select | What happens |
| --- | --- | --- |
| Ordinary HTTP(S) file | Automatic | Uses Motrix if ready, otherwise Direct. A regular link alone does not launch Motrix. |
| Large file, rate limit or SHA-256 verification | `direct` | Uses parallel ranges when supported. Idle workers can take over the unwritten tail of a slower range. |
| Magnet link, torrent, FTP or FTPS | `motrix` | Requires a compatible Motrix installation with the browser bridge enabled. On Windows, launch is on demand by default. |
| HTTP(S) file through standalone aria2c | `aria2` | Explicit selection only. Starts a process for the job and exits when done. Motrix can stay closed. |
| Video page | `ytdlp` | Requires yt-dlp. Set its executable path in Engine Management if needed. |
| Hugging Face repository | `hf` | Requires the hf CLI. Supports revision and file filters. |

**Motrix launch modes** include on demand, with DSH, and manual only. Automatic launch uses an existing compatible installation. Installation requires separate confirmation. If a submission is unconfirmed, check the native Motrix queue before retrying to avoid duplicates.

**Standalone aria2** uses a single-connection local relay. Nexus handles upstream requests and redirect checks. Set `DSH_ARIA2C_PATH` to the absolute path of aria2c or put it on PATH. Windows also checks the Motrix installation for a bundled binary. This mode does not expose RPC, handle torrents or use Direct checkpoints.

<details>
<summary>Preview Engine Management</summary>

![Engine checks, Motrix launch modes and executable paths](assets/engines-090.png)

</details>

## Batch downloads

Give the agent a list of links. The `download_batch` tool accepts **1–20 items** per call and submits up to three at a time. Replace the example URLs and folder with your own.

```json
{
  "save_dir": "D:/Downloads",
  "items": [
    { "url": "https://example.org/manual.pdf", "engine": "direct" },
    { "url": "https://example.org/data.zip", "filename": "dataset.zip" }
  ]
}
```

Results follow input order. Check each item for its `task_ref` or error code. Identical entries in the same batch are skipped. A reference confirms acceptance. Check for `status=completed` and the final path before reporting success. Retry only the items that failed.

| Default tool | Purpose |
| --- | --- |
| `download` | Submit one job. Use `wait_seconds=0` for a large file to get its reference immediately. |
| `download_batch` | Submit independent jobs to one destination directory. |
| `download_status` | Inspect progress, final paths and `allowed_actions`. |
| `download_control` | Pause, resume or cancel a job. Where supported, `purge` deletes files and requires `confirm=true`. |
| `download_doctor` | Check engines, proxies and network policy. |
| `motrix_provision` | Detect or start Motrix, or install it after explicit confirmation. |

The optional `toolPrefix` applies to all six names. The host owner can manage jobs across conversations. Agents can act only on jobs in their own session.

## Pause and resume

- **Paused jobs** stay paused after a restart until you resume them. Pausing is unavailable during final verification or publication.
- **Active Direct jobs** with valid checkpoints are eligible for automatic recovery when DSH restarts. Block reuse requires HTTP Range support and a matching final URL, validator and length. Otherwise the transfer may restart from zero. Corrupt blocks are rejected.
- **Custom request headers** are excluded from restart records. Recreate these jobs after a restart. Expired signed URLs may also need replacement.
- The local cache and key live in `~/.dsh/data/nexus-parts-v1`. Keep this directory private. Removing it discards resume data. Allow for roughly twice the file size while cached blocks and the assembled file coexist.

The default file limit is 20 GiB. Direct uses up to four connections per job above an 8 MiB parallel threshold, with 16 connections globally and six per site. Rate limits apply to application bytes. Zero means unlimited. Up to three alternate HTTPS sources are supported with `expected_sha256`. Switching sources starts a fresh copy.

## Development and support

Run these commands from the repository root with Node.js 24. The standalone process integration test requires a local aria2c binary.

```sh
npm ci --ignore-scripts
npm test
npm pack --ignore-scripts
```

When [filing an issue](https://github.com/zeki520/dsh-download-nexus/issues), include the DSH and plugin versions, engine, job status and error code. Remove cookies, tokens, signed URLs and personal paths.
