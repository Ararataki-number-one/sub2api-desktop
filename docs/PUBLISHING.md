# Publishing Sub2API Desktop

This document is for maintainers publishing a shareable Windows release. Sub2API Desktop is an independent community client and must not be described as an official Sub2API application.

## Current 0.6.3 distribution state

Version 0.6.3 is an unsigned test build. The public maintainer repository is `https://github.com/Ararataki-number-one/sub2api-desktop`; `resources/release-channel.json` retains an empty `manifestUrl`, and production packages exclude the dormant updater module, channel, and trusted-key resources. The release workflow does not generate or publish a desktop update manifest, so desktop self-update is disabled. Do not describe SHA-256 or the source-only Ed25519-capable updater as an Authenticode publisher identity or as an active update service.

The repository does not yet declare a license for the desktop client's own source code. Third-party notices do not grant a license to this repository. Treat redistribution and derivative-work permission as unresolved until the maintainer deliberately selects and adds a client license; do not infer one from the Sub2API upstream license.

The tag workflow must run `scripts/stamp-build-info.mjs` before compilation. A release build is valid only when `resources/build-info.json`, packaged `build-info.json`, `BUILD-INFO.txt`, the Git tag, and `package.json` agree on the public repository, exact 40-character commit, version, tag, Release URL, source URL, and timestamp. Development provenance with null commit/tag fields must never be published as a tagged Release.

## Release policy

- Use semantic versions and matching Git tags: `vMAJOR.MINOR.PATCH`.
- Publish immutable artifacts. Never replace a file under an existing tag while keeping the same filename and version.
- Use GitHub Releases as the public distribution page and source of release notes.
- State whether the build is Authenticode-signed. Do not describe an unsigned build as trusted or verified merely because a SHA-256 file is present.
- Do not bundle Sub2API, WSL, Docker, Docker Desktop, Clash, CC Switch, `socat`, container images, accounts, API keys, proxy profiles, or subscriptions. Managed setup may download allowlisted components from fixed official sources after UAC confirmation; that is not permission to add arbitrary installers or URLs.
- Preserve the non-official-client notice and link to the Sub2API upstream and LGPL-3.0 license in every public release.

## Prerequisites

- A clean Windows build machine or ephemeral Windows CI runner.
- Node.js `>=22.13 <25` and exactly `pnpm@11.9.0`, matching `package.json`.
- A clean checkout of the release tag.
- For signed releases, an Authenticode certificate from a publicly trusted provider or a configured trusted signing service.
- GitHub permission to create a draft release and upload assets.

Do not keep a PFX file or its password in the repository, build logs, release assets, or an unprotected developer profile.

## Prepare the version

Before tagging a release:

1. Update the version in `package.json`, then run the pinned package manager so any importer metadata in the lockfile remains synchronized.
2. Update `CHANGELOG.md` with user-visible changes, upgrade notes, and known limitations.
3. Confirm that `README.md`, both quick-start guides, and `THIRD_PARTY_NOTICES.md` still match the product and bundled dependencies.
4. Confirm the setup policy, runtime script digest, diagnostic codebook, remediation policy, v4 schema, AI handoff, support, and security documents match the code being released.
5. Commit and merge the release metadata to `main`, then create an annotated tag only after all checks pass. Release CI requires the annotated tag to resolve to checked-out `HEAD` and requires that commit to be reachable from `origin/main`; it refuses lightweight, detached, or branch-only tags.

## Build and test

From a clean checkout:

```powershell
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test:ci
pnpm dist:share
```

`pnpm test:ci` runs the unit suite plus the project-local `playwright-core` first-run and delayed-frontend-mount Electron integration tests. They use isolated user-data directories, local fixture servers, and safe-test mode, so they do not start WSL, Docker, Clash, or an existing Sub2API deployment.

`pnpm dist:share` uses `scripts/build-share.ps1` and then the same `scripts/verify-release.ps1` used by release CI. The verifier boots the unpacked application in safe mode; checks exact copies of the setup runtime/policy, build provenance, diagnostic codebook, remediation policy, v4 schema, AI handoff, upstream policy, manager, notices, and guides; verifies both shipped shell-script digests against their runtime constants; restricts the ASAR to compiled application output and package metadata; rejects source maps, sensitive/source-only paths, the disabled desktop updater, live-looking secrets, credential-bearing connection strings, and the build user's profile path; expands the Share ZIP (including AI handoff, support, and security documents); and recomputes the root, version-directory, and ZIP-internal SHA-256 manifests. A release candidate is invalid if any one check fails.

To rerun only the unified post-package checks:

```powershell
pnpm verify:release
```

The verifier supplies `release/win-unpacked/Sub2API Desktop.exe` to `test:packaged:safe`; it never starts the Setup or Portable wrapper. Pass `-RequireAuthenticode` directly to `scripts/verify-release.ps1` only after a real signing identity is configured. Pass `-AllowConfiguredUpdateChannel` only after the repository and signed feed have completed the enablement checklist below.

The real WSL runtime suite is opt-in because it starts existing containers and exercises the configured deployment. It has no developer-machine defaults:

```powershell
$env:SUB2API_TEST_ALLOW_RUNTIME = "1"
$env:SUB2API_TEST_DISTRO = "Ubuntu"
$env:SUB2API_TEST_PROJECT_DIR = "~/sub2api-deploy"
$env:SUB2API_DESKTOP_TEST_EXECUTABLE = "release/win-unpacked/Sub2API Desktop.exe"
# Set this only when Playwright is not installed in the project:
$env:SUB2API_DESKTOP_PLAYWRIGHT_MODULE = "C:\\path\\to\\playwright\\index.mjs"
pnpm test:integration:wsl
```

For Clash mode, also set `SUB2API_TEST_NETWORK_MODE=clash` and `SUB2API_TEST_CLASH_PATH`. Optional overrides are `SUB2API_TEST_COMPOSE_FILE`, `SUB2API_TEST_SERVICE_URL`, `SUB2API_TEST_PROXY_PORT`, and `SUB2API_TEST_RELAY_PORT`. The runtime test accepts any non-empty proxy country and verifies that startup preserves the existing Sub2API container ID.

Expected primary artifacts are:

```text
release/Sub2API-Desktop-Setup-MAJOR.MINOR.PATCH-x64.exe
release/Sub2API-Desktop-Portable-MAJOR.MINOR.PATCH-x64.exe
release/Sub2API-Desktop-Share-MAJOR.MINOR.PATCH-x64.zip
```

Run smoke tests on disposable Windows VMs for both documented paths:

- Existing WSL + Compose deployment with matching proxy settings.
- A supported x64 machine with no WSL distribution: approve UAC, verify WSL/Ubuntu 24.04/Docker/Compose/Sub2API automatic setup, perform a required Windows restart, and confirm journal resume.
- UAC rejected, hardware virtualization unavailable, disk full, and network interrupted: verify no success is claimed, no existing project is overwritten, and the UI provides one resumable next step.
- A restricted network where WSL cannot directly reach the fixed Docker `apt` source: verify automatic fallback uses only the configured Windows loopback Clash port; mirrored WSL uses loopback, NAT binds only a verified WSL/Hyper-V private interface, and `apt`/`curl` receive temporary explicit proxy options.
- Clash port closed, proxy handshake rejected, and TLS certificate validation failed: verify setup pauses with the matching stable code, preserves its journal, never binds `0.0.0.0`, and never retries with insecure TLS.

Also verify safe startup, Windows-side `127.0.0.1` health checks, PostgreSQL/Redis classification, relay persistence, stop/restart behavior, backup and rollback, the original Sub2API web UI, the `ccswitch:` handoff, the loopback observation gateway, conversation-failure classifications, and a v4 support bundle opened in a clean AI session without chat history. For 0.6.3, separately exercise a Sub2API-style SPA that mounts after 12 seconds: the warm-up view must remain runnable and visible to its renderer, no recovery may start before it mounts, and the service view must then become visible without waiting for the final window `load` event. Confirm that local service requests remain direct, official external HTTPS resources are not unconditionally blocked when the applicable native Chromium CSP permits them, Clash mode routes those external resources through the configured Mixed port, and rebuilding the view does not duplicate shared-session listeners. Also reproduce a genuinely blank Sub2API view with the toolbar still visible and a blank desktop shell with the toolbar absent. Confirm the route-nudge/reload/recreate recovery order, `Alt`-menu recovery, recovery-card actions, and metadata-only evidence. Confirm that recovery and network-session reconfiguration preserve cookies, localStorage, IndexedDB, the existing container ID, WSL/Docker state, and database contents.

## Code signing

The current 0.6.3 packages are not Authenticode-signed. The tag workflow intentionally creates an unsigned prerelease draft and must not be treated as the stable public channel.

Public releases should be Authenticode-signed before upload. Configure signing through electron-builder or the selected Windows signing service so that the application executable, Setup installer, and Portable executable are signed with SHA-256 and a trusted timestamp.

For certificate-based electron-builder signing, provide secrets through the protected CI secret store, such as `CSC_LINK` and `CSC_KEY_PASSWORD`. A self-signed certificate is useful for local testing but does not remove public SmartScreen warnings and must not be presented as a trusted public signature.

Verify every final artifact after signing:

```powershell
Get-AuthenticodeSignature .\release\Sub2API-Desktop-*.exe |
  Format-Table Path, Status, StatusMessage, SignerCertificate
```

When the Windows SDK is available, also run:

```powershell
signtool verify /pa /all /v .\release\Sub2API-Desktop-Setup-*.exe
signtool verify /pa /all /v .\release\Sub2API-Desktop-Portable-*.exe
```

Both commands must succeed before the release is called signed. A valid signature does not guarantee immediate SmartScreen reputation; new certificates and low-volume applications may still receive warnings.

### Unsigned builds

If a signing identity is not available:

- Mark the GitHub Release as a pre-release or clearly label it as unsigned.
- Explain the SmartScreen limitation in the release notes and quick-start guide.
- Provide `SHA256SUMS.txt` over HTTPS.
- Keep installation user-initiated. Do not add unattended execution of a downloaded installer.
- Do not ask users to disable SmartScreen globally.

## Checksums

Generate checksums from the final, signed files. Signing after generating checksums invalidates them.

```powershell
$artifacts = Get-ChildItem .\release\Sub2API-Desktop-*.exe
$lines = foreach ($artifact in $artifacts) {
  $hash = (Get-FileHash $artifact.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
  "$hash  $($artifact.Name)"
}
$lines | Set-Content .\release\SHA256SUMS.txt -Encoding ascii
```

`scripts/verify-release.ps1` independently recomputes every listed artifact and verifies exact file coverage in the GitHub Release asset set, version directory, and Share ZIP. The root `SHA256SUMS.txt` covers every directly uploaded executable, blockmap, ZIP, quick-start guide, notice, and build-information file. Keep the manual command above as an additional operator check, not as a replacement for the unified verifier.

## GitHub Release

Create a draft release first. Upload at least:

- Setup installer.
- Setup blockmap generated from the same build.
- Portable executable.
- Share ZIP containing the portable executable, both quick-start guides, provenance, notices, and its checksum.
- `SHA256SUMS.txt`.
- Both quick-start guides, `AI_HANDOFF.md`, `SUPPORT.md`, `SECURITY.md`, and `BUILD-INFO.txt`.
- `THIRD_PARTY_NOTICES.md`.

The release body must include:

- The non-official-client statement.
- Supported Windows and architecture.
- Automatic setup scope, its UAC/restart/network limits, and a link to the appropriate quick-start guide.
- Conversation-failure diagnosis and v4 AI support-bundle privacy boundary.
- Exact source repository, commit, tag, and Release/source URLs from `BUILD-INFO.txt`.
- Signed or unsigned status.
- Upgrade impact, including whether Sub2API API requests may be interrupted.
- Known issues and rollback instructions.
- Links to the Sub2API upstream and LGPL-3.0 license.

The included tag workflow uses two permission boundaries. Its Windows build job has only `contents: read`, checks that the tag is annotated, resolves to checked-out `HEAD`, matches the event commit, and is reachable from `origin/main`. It runs typecheck and `test:ci` while the checked-in provenance is still the honest development form, stamps exact release provenance only after tests pass, then performs packaging, packaged-safe boot, ASAR privacy validation, and all hash checks. To avoid retaining two identical Portable copies, the one-day Actions artifact carries Setup, Share ZIP, checksums, and small documents with transport compression disabled. The publish job first compares the remote annotated tag object's SHA with the object verified by the build, then extracts Portable from the already verified Share ZIP and rechecks the complete root `SHA256SUMS.txt`. A separate job attached to the `release` environment receives `contents: write` and creates an unsigned prerelease draft from those exact verified bytes. Protect the `release` environment with required reviewers and restrict `v*.*.*` tags with a repository ruleset. The workflow fails instead of replacing an existing Release under the same tag.

Because 0.6.3 is unsigned, do not promote its draft as a normal stable release. Once an Authenticode identity exists, require it in `verify-release.ps1`, download the draft assets on a clean machine, verify them again, and only then publish.

Example manual draft workflow with GitHub CLI:

```powershell
gh release create vMAJOR.MINOR.PATCH --draft --title "Sub2API Desktop MAJOR.MINOR.PATCH" --notes-file .\release-notes.md
gh release upload vMAJOR.MINOR.PATCH .\release\Sub2API-Desktop-Setup-MAJOR.MINOR.PATCH-x64.exe
gh release upload vMAJOR.MINOR.PATCH .\release\Sub2API-Desktop-Setup-MAJOR.MINOR.PATCH-x64.exe.blockmap
gh release upload vMAJOR.MINOR.PATCH .\release\Sub2API-Desktop-Portable-MAJOR.MINOR.PATCH-x64.exe
gh release upload vMAJOR.MINOR.PATCH .\release\Sub2API-Desktop-Share-MAJOR.MINOR.PATCH-x64.zip
gh release upload vMAJOR.MINOR.PATCH .\release\SHA256SUMS.txt .\release\BUILD-INFO.txt .\release\QUICK_START_zh-CN.md .\release\QUICK_START_en.md .\release\AI_HANDOFF.md .\release\SUPPORT.md .\release\SECURITY.md .\release\THIRD_PARTY_NOTICES.md
```

Download the assets from the draft release on a clean machine, verify signatures and hashes again, and only then publish the release.

## Client update manifest

The current manifest format is:

```json
{
  "version": "MAJOR.MINOR.PATCH",
  "url": "https://downloads.example.com/Sub2API-Desktop-Setup-MAJOR.MINOR.PATCH-x64.exe",
  "sha256": "64 lowercase hexadecimal characters",
  "notes": "Plain-text release summary",
  "keyId": "ed25519-public-key-id",
  "signature": "base64 Ed25519 signature"
}
```

The source-only future updater requires both the manifest and package URL to use HTTPS. It rejects credentials, fragments, invalid versions, non-EXE/MSI packages, files larger than 512 MB, and arbitrary redirects. A future embedded stable channel must set `requireSignature=true`; its manifest must carry a valid Ed25519 signature from the matching packaged key. The package bytes must also match the manifest SHA-256.

The future updater allows only a controlled GitHub chain within the same repository: `releases/latest/download` to a versioned Release asset and then to GitHub's official asset hosts. Other cross-site, credentialed, non-default-port, or HTTPS-to-HTTP redirects are rejected. The current 0.6.3 package excludes the updater module and channel/key resources; its workflow deliberately does not generate a desktop update manifest. The manifest generator remains a maintainer tool for a future, explicitly enabled feed.

Source metadata intentionally retains an empty `manifestUrl`, while current production packages omit update-channel resources entirely. After configuring a signed GitHub Release channel, publish a manually installed bootstrap build that restores and embeds the reviewed updater, real channel, and trusted key; only subsequent versions can use self-update.

Before enabling the feed, establish a maintainer-owned repository, protect its `release` environment, store `UPDATE_SIGNING_PRIVATE_KEY_BASE64` and `UPDATE_SIGNING_KEY_ID` only in protected secrets, require Authenticode for all executable targets, and restore the updater module, channel/key packaging, and manifest generation as one reviewed change. Verify the matching public key in the bootstrap build, then test a complete bootstrap-to-next-version update. Key rotation requires a separately tested transition plan; changing the single channel `keyId` in place strands older clients.

Before publishing the manifest:

1. Upload the already signed package without changing its bytes.
2. Confirm that the asset resolves through only the allowed GitHub Release redirect chain and returns `200`.
3. Verify the manifest Ed25519 signature with the public key embedded in the client.
4. Recompute the remote file's SHA-256 and compare it with the manifest.
5. Test update checking and downloading from the immediately previous client version.
6. Publish the manifest only after the GitHub Release is public and verified.

Ed25519 authenticates the update metadata and SHA-256 binds it to the package bytes, but neither mechanism gives the executable a Windows publisher identity. The current packages still lack Authenticode and may trigger SmartScreen. Automatic installer execution must remain disabled until the downloaded package also has a verified, trusted Authenticode signature.

## Upstream metadata reports

The weekly compatibility workflow produces two machine-readable, metadata-only reports:

- `compatibility-report.json` records the latest stable GitHub Release ID, tag, tag object, resolved commit SHA, publication time, and the SHA-256 result for the already-approved deployment templates.
- `image-digests.json` uses `docker buildx imagetools inspect` to resolve each configured image reference to an exact registry manifest digest and immutable `repository@sha256:...` reference.

Both reports set `metadataOnly=true` and `changesApplied=false`. The workflow does not run `docker pull`, download image layers, start containers, edit the compatibility policy, or update a user deployment. A GitHub stable-tag/template change or any inspection failure opens a maintenance issue and fails the workflow. Docker manifest digests are separate evidence for manual comparison and do not independently trigger a change alert because this release keeps no second approved-digest baseline. A maintainer must review the evidence, test provision/update/rollback in an isolated WSL/Docker environment, and approve the exact tag, template hashes, and digest before changing policy or publishing compatibility claims.

## Rollback and withdrawal

- Do not mutate an already published artifact or checksum file.
- For a normal defect, publish a new patch version and point the update manifest to it.
- For a critical defect, remove or disable the update-manifest entry first, mark the GitHub Release as affected, and publish recovery instructions.
- Sub2API image rollback and desktop-client rollback are separate. Release notes must say which component is affected.
- Preserve previous signed installers so users can perform a documented client rollback without changing their Sub2API data.
