# Sub2API Desktop Quick Start

> [!IMPORTANT]
> Sub2API Desktop is an independent community client. It is not an official Sub2API project and does not represent the Sub2API maintainers. Report client and release-package issues to this client repository, not to the Sub2API upstream project.

> [!WARNING]
> Version 0.5.0 is an unsigned test build. No maintainer-owned public GitHub Release repository is configured, desktop updater and channel resources are excluded from production packages, and desktop self-update remains disabled. Windows may show SmartScreen; SHA-256 does not provide an Authenticode publisher identity.

The client manages and displays a local Sub2API deployment. Once WSL2 and Docker Engine are ready, it can also create a deployment from SHA-256-verified official Sub2API templates. Version 0.5.0 detects missing prerequisites and offers fixed, allowlisted assistance, but the installer does not include Sub2API, WSL, Docker, Clash Verge/Clash Verge Rev, CC Switch, `socat`, or container images. It does not create API keys or proxy subscriptions.

## Path 1: Use an existing deployment

This is the shortest path. Before starting, verify that:

- WSL is installed and the target distribution opens normally.
- `docker info` and `docker compose version` work inside that distribution.
- A Compose project already exists. The default path is `~/sub2api-deploy`.
- The Compose project contains a service named `sub2api`; the defaults also expect `postgres` and `redis`.
- Sub2API publishes local port `8080`.
- If a proxy is required, Clash Verge or Clash Verge Rev is installed on Windows, its Mixed port is available, and `socat` is installed in WSL. Direct environments need neither component.

Steps:

1. Download either the `Setup` installer or the `Portable` build from this repository's GitHub Releases page. `Setup` is recommended for regular use.
2. Compare the file with the accompanying `SHA256SUMS.txt`:

   ```powershell
   Get-FileHash .\Sub2API-Desktop-Setup-*.exe -Algorithm SHA256
   ```

3. Current public test builds are not Authenticode-signed, so Windows may show SmartScreen. Continue through "More info" only after verifying both the download source and SHA-256. Follow your organization's policy on managed devices.
4. Start Sub2API Desktop. If your deployment differs from the defaults, open **Control Center > Settings** and update the WSL distribution, project path, Clash executable, and ports.
5. The client safely restores existing containers and the proxy relay. When the toolbar reports that the service is available, the original Sub2API web UI becomes the main window content.
6. If a required container is missing or its proxy settings do not match, inspect **Runtime status** and explicitly choose **Start / restore path**. This action never runs `docker compose down` or deletes volumes.

Prefer this local API address:

```text
http://127.0.0.1:8080
```

On some Windows systems, `localhost` resolves to an unavailable IPv6 loopback address first. Use `127.0.0.1` when a local connection times out.

## Path 2: Prepare a new Windows machine

The client stays lightweight and does not bundle system runtimes. First-run detection checks WSL2, the Linux distribution, base tools, Docker, Compose v2, disk space, and proxy prerequisites; missing items lead only to fixed official links or visible installation steps. Prepare a new machine in this order:

1. Install WSL and a Linux distribution using Microsoft's instructions:

   ```powershell
   wsl --list --online
   wsl --install -d <DistributionName>
   ```

   Restart Windows and finish the distribution's first-run setup. The distribution selected in the client must exactly match `wsl --list --quiet`.

2. Follow Docker's official instructions to install Docker Engine in that WSL distribution. Version 0.5.0 supports only Docker Engine inside WSL; Docker Desktop backends are not supported or tested. Verify:

   ```bash
   docker info
   docker compose version
   ```

3. Install and start Sub2API Desktop, then select the distribution, project path, and network mode on the first-run screen.
4. If the project does not exist, choose **Create from official template**. The client downloads and verifies the tested `Wei-Shaw/sub2api v0.1.162` Compose and environment templates, generates random database, administrator, JWT, and TOTP secrets, then uses a separate override to pin the policy-approved `weishaw/sub2api:<version>@sha256:<index-digest>` before creating containers. It never overwrites a non-empty directory.
5. Direct environments need no extra network component. If a proxy is required, configure Clash Verge/Clash Verge Rev on Windows and install `socat` in WSL. On Ubuntu/Debian, confirm the client's fixed package step or run it manually:

   ```bash
   sudo apt update
   sudo apt install -y socat
   ```

6. The generated administrator password is stored in the project's `.env`. Read it with `grep '^ADMIN_PASSWORD=' ~/sub2api-deploy/.env` and never publish that file.
7. Optional: install CC Switch. The client only hands `ccswitch:` links emitted by the Sub2API page to an application that has already registered that protocol. It does not install or update CC Switch.

Environment assistance never modifies the system silently. It can open only allowlisted Microsoft, Docker, and Clash official HTTPS pages or produce visible `apt-get` steps with fixed package names for Ubuntu/Debian. Administrator and restart requirements are shown before execution. The client accepts no arbitrary URL, command, or package name and never reads or stores a `sudo` password.

## Common states

- `Sub2API project or Compose file not found`: check the WSL distribution and project path.
- `Existing container not found`: verify the Compose deployment, then explicitly run **Start / restore path**.
- `Clash port is not listening`: start Clash and verify its Mixed port and executable path.
- `Proxy relay is not running`: confirm that `socat` is installed in WSL, then inspect the control-center log.
- `WSL service is healthy, but the Windows local address is unavailable`: check how port `8080` is published and use `127.0.0.1`.
- Docker reports `unhealthy` while the web page works: inspect the health-check output; inherited proxy variables can make an older probe report a false failure.

## Switching proxy nodes and unified diagnostics

You may switch Clash to Taiwan, Japan, the United States, or any other working node while keeping the local Mixed port unchanged. The client uses a separate HTTPS probe for reachability; the country code is display-only. A missing or changed country code does not recreate containers. A read-only health check runs every two minutes and attempts safe recovery only after three consecutive failures.

Unified diagnostics has quick and full modes. Quick mode checks the local runtime path and aggregate account-pool health for routine troubleshooting. Full mode additionally verifies consistency between the official Release, Docker image, and local image lock. Checks follow their dependency order, skip meaningless downstream probes when a prerequisite is missing, and identify the primary fault layer.

Management, update, diagnostic, and web-loading failures automatically create a sanitized Markdown diagnostic report, retaining the latest 10. Use **Export report** on the error card and upload the generated file from Downloads to a new AI conversation. All checks run locally; the client does not collect or upload account details, chat content, or raw logs. A report contains only sanitized settings, preflight/status and exit-code data, sanitized manager events, network probes, image-lock/verified-candidate metadata, aggregate account-state counts, five-minute aggregate metrics, and missing-evidence markers. It excludes error text, request or response bodies, chat history, account details/API credentials, and raw container logs.

## Updates

The **Updates** page separates Sub2API service updates from desktop-client version status:

- `Check and update Sub2API`: strictly binds the latest stable GitHub tag/commit to the matching Docker tag's OCI index, unique `linux/amd64` manifest, config digest, and OCI version/revision/source labels. An update can be confirmed only when that complete candidate is consistent and newer. The client then pulls and re-verifies the immutable `tag@sha256:<index-digest>`, backs up PostgreSQL and configuration, and switches only the `sub2api` application container. Active API requests may be interrupted briefly.
- `Sub2API Desktop updates`: version 0.5.0 exposes no check or download action and excludes the unconfigured updater, channel, and public-key resources from production packages. Obtain a later client manually from a maintainer-confirmed release page and verify its SHA-256; this still does not provide an Authenticode publisher identity.

The weekly maintenance report resolves the exact tag and commit SHA for the latest stable GitHub Release and records the current Docker registry manifest digest. It is explicitly `metadata-only`: it does not pull image layers, run containers, or modify a deployment. A GitHub tag/template change or an inspection failure opens a maintenance issue. Docker digests are evidence for manual comparison; a digest change alone does not trigger an alert or mean that the client updated anything.

A new restorable backup contains `sub2api.dump`, `metadata.tsv`, `SHA256SUMS`, Compose/environment configuration, and a retained local image tag named `sub2api-desktop-backup:<backup-id>`. It is restorable only after its checksums, PostgreSQL archive, and local image all pass verification. Legacy backups containing `sub2api.sql` remain visible but always report `restorable=false`; the client does not treat them as directly restorable archives.

See [PUBLISHING.md](PUBLISHING.md) for release and update-feed requirements. See [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) for upstream projects and license notices.

## Upstream links

- Official Sub2API upstream: <https://github.com/Wei-Shaw/sub2api>
- Sub2API LGPL-3.0 license: <https://github.com/Wei-Shaw/sub2api/blob/main/LICENSE>
- GNU LGPL-3.0: <https://www.gnu.org/licenses/lgpl-3.0.html>
- Microsoft WSL: <https://learn.microsoft.com/windows/wsl/install>
- Docker Engine: <https://docs.docker.com/engine/install/>
- Clash Verge Rev: <https://github.com/clash-verge-rev/clash-verge-rev>
- CC Switch: <https://github.com/farion1231/cc-switch>
