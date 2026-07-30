# Sub2API Desktop 0.6.3 Quick Start

> [!IMPORTANT]
> Sub2API Desktop is an independent community client. It is not an official Sub2API project and does not represent the Sub2API maintainers. Report client and package issues at <https://github.com/Ararataki-number-one/sub2api-desktop>.

> [!WARNING]
> Version 0.6.3 is an unsigned test build, so Windows may show an unknown-publisher SmartScreen warning. Download only from this repository's GitHub Releases and verify `SHA256SUMS.txt` first. SHA-256 verifies file identity but is not an Authenticode publisher signature. Desktop-client self-update remains disabled.

The client displays the original Sub2API web UI; it does not contain Codex or chat features. It prepares, starts, updates, and diagnoses the local Sub2API service. When the upstream web UI changes, the client displays that updated UI directly.

## New computer: one-button setup

Supported baseline: Windows 10 2004 (build 19041) or newer, x64, available hardware virtualization, sufficient disk space, and working network access. Managed setup uses official Ubuntu 24.04 and Docker Engine inside WSL2. It does not install Docker Desktop.

1. Download `Sub2API-Desktop-Setup-0.6.3-x64.exe` from [GitHub Releases](https://github.com/Ararataki-number-one/sub2api-desktop/releases). Setup is recommended for normal use; Portable is available when installation is not wanted.
2. Verify the SHA-256 in the download directory:

   ```powershell
   Get-FileHash .\Sub2API-Desktop-Setup-0.6.3-x64.exe -Algorithm SHA256
   ```

   It must exactly match the same Release's `SHA256SUMS.txt`.
3. Open the client and select **Start automatic setup**. It checks the PC, prepares WSL, installs Ubuntu 24.04, installs Docker Engine and Compose inside WSL, deploys PostgreSQL/Redis/Sub2API, and verifies the local web page.
4. Approve the Windows administrator prompt. If Windows must restart, restart normally and reopen the client; setup resumes from the last verified step.
5. When the original Sub2API admin page opens, sign in and add at least one upstream account you are authorized to use. This is the only business-authorization step the client cannot perform. It never reads or stores the account password.
6. Continue setup in the client. It reports **Ready** only after the environment, containers, admin page, and account pool pass verification. After that, opening Sub2API Desktop keeps WSL and the service available; no separate WSL terminal window is required.

Automatic setup executes only shipped action IDs, fixed packages, and fixed official URLs. Runtime scripts are SHA-256 checked. If the app is closed during setup, it finishes the current fixed step, verifies the real state, atomically saves progress, and then exits; reopening resumes from that verified point. WSL mutations also use a non-blocking exclusive lock, so an abnormal exit, WSL restart, or temporary network interruption cannot make two setup runs mutate the distro concurrently or overwrite existing Docker data.

### Conditions software cannot bypass

No client can guarantee installation regardless of external conditions. These cases require the user to complete the one next step displayed in the app:

- Rejected UAC: retry that step and approve the administrator action.
- Virtualization disabled in BIOS/UEFI: enable it using the computer vendor's instructions.
- Windows restart required: restart and reopen the client.
- Insufficient disk space: free space and retry.
- Microsoft, Docker, GitHub, proxy, or upstream service unavailable: restore connectivity or wait for the external service, then retry.
- No usable upstream account, rate limit, or exhausted quota: resolve the account pool in the original Sub2API page.

The client does not claim success in these states. It preserves verified work and data, reports the blocking layer and retry status, and remains resumable.

First setup prefers a direct connection. If direct access to the official sites fails and the configured Clash Mixed port is reachable on Windows loopback, the client saves and uses Clash automatically. Mirrored WSL uses loopback; NAT WSL uses a temporary relay bound only to a verified local WSL/Hyper-V private interface, with its target fixed to Windows `127.0.0.1`. `apt` and `curl` receive only explicit, temporary setup proxy options. An unreachable port or a DNS, TCP, TLS, Docker Registry, or GitHub verification failure pauses setup with a stable code and preserves the journal; TLS verification is never bypassed.

Settings use two same-directory atomic generations: `settings.json` and `settings.json.bak`. A valid backup can recover a damaged primary. If neither generation validates, only self-check and support-bundle export remain available; the client never starts or mutates WSL/containers using guessed defaults. In managed Ubuntu, Docker proxy reconciliation may modify only `90-sub2api-desktop-proxy.conf` with the `# SUB2API_DESKTOP_DOCKER_PROXY_V1` ownership marker. A node, port, or WSL gateway change triggers revalidation; an unowned file is never overwritten.

## Existing WSL / Sub2API deployment

Upgrades migrate old settings to `existing-wsl` mode. The client never silently adopts an existing distribution, non-empty project, or database, and does not replace it with managed Ubuntu 24.04.

1. Open **Control Center > Settings** and confirm the WSL distribution, project directory, local service URL, and network mode.
2. The default project directory is `~/sub2api-deploy`; the default web URL is `http://127.0.0.1:8080/admin/ops`.
3. Run **Quick self-check** to verify Docker, PostgreSQL, Redis, Sub2API, and the loopback port.
4. Use **Start / restore path** only when the status card calls for it. The client never runs `docker compose down`, `down -v`, or deletes volumes.

Managed setup never overwrites a non-empty directory. If the path belongs to another project, setup stops with `existing-project-not-managed`; select the correct project in advanced settings.

## Codex / CC Switch addresses

The direct Sub2API API address is:

```text
http://127.0.0.1:8080
```

Version 0.6.0 enables a loopback-only conversation observation gateway for new installations:

```text
http://127.0.0.1:18080
```

It streams requests to Sub2API and does not cache prompt or response bodies. Keep the client running and select the Codex **Import to CCS** action on the original Sub2API API-key page. The client fully validates the `ccswitch:` link and its source; when the observation gateway is actually listening, it changes only the Codex API endpoint to `127.0.0.1:18080` in memory before handing the link to CC Switch. The management homepage and usage query remain on `8080`, and the API key is unchanged. The client does not read or edit CC Switch private storage. The observation port is configurable in advanced settings.

Codex profiles imported before 0.6.0 still point to `8080`; after upgrading, keep the observation gateway enabled and import the profile once again from the original Sub2API page. Direct use of `127.0.0.1:8080` still works. In that mode, self-check can use health and aggregate metrics to identify the most likely cause, but cannot observe the exact status category of that request and marks the evidence as missing. Migrated settings leave the gateway disabled to avoid silently changing existing CC Switch behavior; enable it in Settings before re-importing.

## Diagnose a failed conversation

For Codex errors such as 400, 401, 403, 404, 405, 413, 422, 429, 500, 503, timeout, or connection failure:

1. Keep the client open and open **Self-check**.
2. Select **Conversation failure self-check**. It does not send a real or paid model request.
3. Read the result card. It identifies Windows/WSL, Docker/Compose, PostgreSQL, Redis, local Sub2API, API credentials/request configuration, account pool, proxy/network, upstream provider, or insufficient evidence as the primary layer.
4. Use only the fixed repair actions shown by the card. HTTP 503 alone does not prove WSL or Docker is broken. When local health is good and account/upstream evidence is bad, the client reports the issue without restarting the runtime.

Full self-check additionally verifies the official GitHub Release, Docker image tag/digests/OCI revision, and local image lock. Quick self-check is intended for routine use. Both use read-only aggregate evidence and send no model request.

## Export a repair bundle for a new AI

After conversation self-check, select **Export AI support bundle**. The client revalidates the bundle, creates `Sub2API-Desktop-Support-<timestamp>.zip` in Downloads, and selects it in File Explorer. The ZIP contains only:

```text
snapshot.json   authoritative structured incident snapshot
report.md       human/AI-readable explanation
manifest.json   SHA-256 manifest for both payload files
```

Attach that ZIP directly to a new AI conversation and tell the AI to read `snapshot.json` first. The report already includes the GitHub repository URL. No manual compression or current/previous chat transcript is needed. Exact client commit/tag, setup journal, fault code, confidence, missing evidence, and allowed repair action IDs give the new AI enough context to propose the next bounded step. A report cannot execute shell commands or bypass normal client confirmations.

The bundle is always `privacyLevel=metadata-only`. It excludes chat history, prompts, replies, API keys, tokens, cookies, passwords, connection strings, login sessions, account details, email addresses, user IDs, raw error bodies, raw request IDs, user-profile paths, and raw container logs. A request ID may appear only as an irreversible hash. Review `report.md` before sharing and do not add screenshots or `.env` files containing credentials.

See [AI_HANDOFF.md](https://github.com/Ararataki-number-one/sub2api-desktop/blob/main/docs/AI_HANDOFF.md) for the AI workflow, [SUPPORT.md](https://github.com/Ararataki-number-one/sub2api-desktop/blob/main/SUPPORT.md) for support steps, and [SECURITY.md](https://github.com/Ararataki-number-one/sub2api-desktop/blob/main/SECURITY.md) for the privacy boundary. The Share ZIP also contains local copies of all three files.

## Recover a blank page

First check whether the top toolbar is still visible:

- If the toolbar remains but the Sub2API area below it is blank, use **Recover page (keep sign-in)** or the toolbar refresh action. The client also performs a bounded automatic recovery after it confirms that the web page did not actually render.
- If the entire window is blank, including the toolbar, press `Alt` to show the application menu and select **Reload client interface**. The menu also offers **Recover Sub2API page (keep sign-in)**.

Without an explicit loading error, version 0.6.3 first gives the page at least 30 uninterrupted seconds to mount its frontend. If the page is still blank, recovery performs an in-memory SPA route nudge, one cache-bypassing reload, and finally recreates the web view with the same persistent session. Automatic recovery no longer clears the HTTP cache, CacheStorage, or Service Worker data. It does not clear cookies, localStorage, or IndexedDB, so sign-in and web data are preserved. Page recovery does not restart WSL, Docker, PostgreSQL, Redis, or Sub2API and does not change accounts, databases, or configuration.

Version 0.6.3 keeps the warm-up web view runnable while the Vue management page mounts. As soon as `#app` contains frontend elements, the client shows it even if an optional resource is still loading. External HTTPS resources that Chromium permits under each document's applicable CSP are not unconditionally blocked; in Clash mode they use the configured Mixed port while local Sub2API requests remain direct. Changing the network mode or port reloads only the web session and preserves sign-in, containers, and the database.

If automatic and manual recovery both fail, use **Run read-only check again** and **Export AI support bundle** on the recovery card. A stopped Sub2API service, lost network access, or an operating-system/GPU-driver problem may still require the separate action reported by self-check, so page recovery cannot guarantee a fix for every blank-window cause.

## Proxy nodes

Direct mode does not require Clash. For proxy mode, install and run Clash Verge/Clash Verge Rev on Windows, then select Clash in advanced settings and enter its Mixed port. The client prepares the `socat` relay inside WSL.

With the Mixed port unchanged, you may switch to Taiwan, Japan, the United States, or any other working node. Country is display-only; a country change or failed country lookup never recreates containers. If the Mixed port changes, update Settings and retest. The client does not create proxy subscriptions and cannot guarantee a third-party node.

## Sub2API updates and backups

**Check and update Sub2API** accepts only a verified candidate: the official stable GitHub tag/commit, same-version Docker tag, unique `linux/amd64` manifest, config digest, and OCI version/revision/source must all agree. The client never follows `latest`.

After confirmation, it pulls and re-verifies the immutable `tag@sha256:<digest>`, creates a PostgreSQL/configuration snapshot, and switches only the `sub2api` application container. PostgreSQL, Redis, networks, and volumes remain in place. Backup failure leaves the current service running. Switch failure restores the old image lock and attempts to restart the old container. Database restore always requires selecting a verified safe snapshot and confirming again.

Desktop-client self-update remains disabled. Download later versions manually from this repository's GitHub Releases and verify both `SHA256SUMS.txt` and `BUILD-INFO.txt`. Build information must name the public repository, exact commit, tag, Release URL, and source URL.

## Upstream links

- Official Sub2API upstream: <https://github.com/Wei-Shaw/sub2api>
- Sub2API LGPL-3.0 license: <https://github.com/Wei-Shaw/sub2api/blob/main/LICENSE>
- Microsoft WSL: <https://learn.microsoft.com/windows/wsl/install>
- Docker Engine: <https://docs.docker.com/engine/install/>
- Clash Verge Rev: <https://github.com/clash-verge-rev/clash-verge-rev>
- CC Switch: <https://github.com/farion1231/cc-switch>
