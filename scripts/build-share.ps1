$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

$projectRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$releaseRoot = Join-Path $projectRoot "release"
$package = Get-Content -LiteralPath (Join-Path $projectRoot "package.json") -Raw | ConvertFrom-Json
$version = [string]$package.version
$buildInfoPath = Join-Path $projectRoot "resources/build-info.json"
if (-not (Test-Path -LiteralPath $buildInfoPath -PathType Leaf)) {
  throw "Missing build provenance: $buildInfoPath"
}
$buildProvenance = Get-Content -LiteralPath $buildInfoPath -Raw -Encoding utf8 | ConvertFrom-Json
if ([int]$buildProvenance.schemaVersion -ne 1 -or [string]$buildProvenance.appVersion -ne $version) {
  throw "resources/build-info.json does not match package version $version"
}
$arch = "x64"
$setupName = "Sub2API-Desktop-Setup-$version-$arch.exe"
$blockmapName = "$setupName.blockmap"
$portableName = "Sub2API-Desktop-Portable-$version-$arch.exe"
$shareName = "Sub2API-Desktop-Share-$version-$arch.zip"
$deliverable = Join-Path $releaseRoot "Sub2API-Desktop-$version-$arch"
$staging = Join-Path $releaseRoot ".share-staging-$version-$PID"

function Assert-UnderRelease([string]$Path) {
  $full = [System.IO.Path]::GetFullPath($Path)
  $prefix = [System.IO.Path]::GetFullPath($releaseRoot) + [System.IO.Path]::DirectorySeparatorChar
  if (-not $full.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw "Refusing to modify a path outside the release directory: $full"
  }
}

function Format-BuildValue($Value, [string]$Fallback = "not stamped (development build)") {
  $text = [string]$Value
  if ([string]::IsNullOrWhiteSpace($text)) { return $Fallback }
  return $text
}

Assert-UnderRelease $deliverable
Assert-UnderRelease $staging

$required = @($setupName, $blockmapName, $portableName)
foreach ($name in $required) {
  $source = Join-Path $releaseRoot $name
  if (-not (Test-Path -LiteralPath $source -PathType Leaf)) {
    throw "Missing release artifact: $source"
  }
}

if (Test-Path -LiteralPath $deliverable) {
  Remove-Item -LiteralPath $deliverable -Recurse -Force
}
if (Test-Path -LiteralPath $staging) {
  Remove-Item -LiteralPath $staging -Recurse -Force
}
New-Item -ItemType Directory -Path $deliverable, $staging | Out-Null

try {
  foreach ($name in $required) {
    Copy-Item -LiteralPath (Join-Path $releaseRoot $name) -Destination $deliverable
  }
  $documents = @(
    (Join-Path $projectRoot "docs/QUICK_START_zh-CN.md"),
    (Join-Path $projectRoot "docs/QUICK_START_en.md"),
    (Join-Path $projectRoot "docs/AI_HANDOFF.md"),
    (Join-Path $projectRoot "SUPPORT.md"),
    (Join-Path $projectRoot "SECURITY.md"),
    (Join-Path $projectRoot "THIRD_PARTY_NOTICES.md")
  )
  foreach ($document in $documents) {
    Copy-Item -LiteralPath $document -Destination $deliverable
  }

  $signatureTargets = @(
    (Join-Path $deliverable $setupName),
    (Join-Path $deliverable $portableName)
  )
  $signatureLines = Get-AuthenticodeSignature $signatureTargets | ForEach-Object {
    "Signature $([System.IO.Path]::GetFileName($_.Path)): $($_.Status)"
  }
  $buildInfo = @(
    "Sub2API Desktop $version",
    "Platform: Windows $arch",
    "Build provenance schema: $([int]$buildProvenance.schemaVersion)",
    "Source repository: $(Format-BuildValue $buildProvenance.repositoryUrl)",
    "Source channel: $(Format-BuildValue $buildProvenance.channel)",
    "Source commit: $(Format-BuildValue $buildProvenance.commit)",
    "Source tag: $(Format-BuildValue $buildProvenance.tag)",
    "Release URL: $(Format-BuildValue $buildProvenance.releaseUrl)",
    "Source URL: $(Format-BuildValue $buildProvenance.sourceUrl)",
    "Built at: $(Format-BuildValue $buildProvenance.builtAt)",
    "This is an independent community client, not an official Sub2API release.",
    "Desktop self-update: disabled; the public repository exists, but a signed update channel is not configured."
  ) + $signatureLines
  [System.IO.File]::WriteAllLines((Join-Path $deliverable "BUILD-INFO.txt"), $buildInfo)

  $rootDocumentNames = @(
    "QUICK_START_zh-CN.md",
    "QUICK_START_en.md",
    "AI_HANDOFF.md",
    "SUPPORT.md",
    "SECURITY.md",
    "THIRD_PARTY_NOTICES.md",
    "BUILD-INFO.txt"
  )
  foreach ($name in $rootDocumentNames) {
    Copy-Item -LiteralPath (Join-Path $deliverable $name) -Destination $releaseRoot -Force
  }

  $signingStatus = if (@(Get-AuthenticodeSignature $signatureTargets | Where-Object Status -ne "Valid").Count -eq 0) {
    "Authenticode signed and verified"
  } else {
    "Unsigned; Windows SmartScreen may show an unknown-publisher warning"
  }
  $releaseNotes = @"
Sub2API Desktop is an independent community client and is not affiliated with or endorsed by the Sub2API upstream project.

- Version: $version
- Platform: Windows x64 (no native ARM64 package in this release)
- Signature: $signingStatus
- Automatic setup: on a supported Windows x64 host, one resumable flow enables WSL, installs the managed Ubuntu 24.04 distribution, installs Docker Engine and Compose inside WSL, and deploys Sub2API from the verified policy
- Setup recovery: UAC, a required Windows restart, process interruption, or a temporary network failure is journaled; reopen the client and continue from the last verified postcondition
- Existing deployments: never silently adopted or overwritten; advanced settings retain the existing-WSL path
- Embedded web-page fix: a slow Sub2API SPA receives a 30-second uninterrupted frontend warm-up in a runnable offscreen view; as soon as #app contains frontend elements it becomes visible without waiting for the final load event
- Display-only recovery: the fixed order is an in-memory SPA route nudge, one cache-bypassing reload, then web-view recreation; automatic recovery does not clear HTTP cache, CacheStorage, or Service Worker data, preserves sign-in storage, and does not rebuild containers, restart WSL/Docker, or modify the database
- Conversation diagnosis: verified Codex CC Switch imports automatically use the listening loopback observation gateway; a read-only self-check separates Windows/WSL, Docker/Compose, PostgreSQL, Redis, Sub2API, authentication, account-pool, proxy/network, and upstream failures without sending a paid model request
- AI support bundle v4: exports snapshot.json, report.md, and manifest.json with metadata-only evidence, allowlisted repair action IDs, file hashes, and exact GitHub build provenance; chat history, prompts, replies, credentials, account details, raw error bodies, and container logs are excluded
- Build provenance: BUILD-INFO.txt records the exact repository, source commit, tag, Release URL, source URL, and build timestamp stamped by release CI
- Security: setup and manager scripts are SHA-256 checked at runtime; release verification checks all packaged policy/diagnostic resources, ASAR contents, privacy patterns, and ZIP hashes
- Requirements outside client control: Windows build 19041+ x64, hardware virtualization, UAC approval, enough disk space, and working access to Microsoft/Docker/GitHub/upstream services
- Restricted-network setup: direct access is preferred; when it fails and the configured Windows loopback Clash Mixed port is reachable, mirrored WSL uses loopback and NAT WSL uses a temporary relay bound only to a verified local WSL/Hyper-V private interface; apt/curl receive explicit temporary proxy options
- Desktop self-update: disabled because a signed GitHub Release update channel is not configured
- Sub2API update reports: metadata-only; exact GitHub Release identity and Docker registry digest checks do not pull images, run containers, or change the deployment
- Upgrade impact: an explicitly confirmed Sub2API image update can briefly interrupt API requests

The setup flow cannot bypass rejected UAC, disabled BIOS/UEFI virtualization, a Windows restart that the user never performs, unavailable networks, or an upstream outage. In those cases it preserves completed work, reports one concrete next step, and remains resumable rather than claiming success. Clash fallback never disables TLS verification or binds its NAT relay to an unverified or public interface.

Verify the downloaded file against SHA256SUMS.txt before running it. The Share ZIP contains the portable client, both quick-start guides, AI handoff/support/security documents, BUILD-INFO.txt with source provenance, notices, and an internal checksum manifest.

Source repository: $(Format-BuildValue $buildProvenance.repositoryUrl)
Source commit: $(Format-BuildValue $buildProvenance.commit)
Source tag: $(Format-BuildValue $buildProvenance.tag)
Release URL: $(Format-BuildValue $buildProvenance.releaseUrl)
Source URL: $(Format-BuildValue $buildProvenance.sourceUrl)
Built at: $(Format-BuildValue $buildProvenance.builtAt)
Upstream: https://github.com/Wei-Shaw/sub2api
Upstream license: https://github.com/Wei-Shaw/sub2api/blob/main/LICENSE
"@
  [System.IO.File]::WriteAllText((Join-Path $releaseRoot "RELEASE_NOTES.md"), $releaseNotes)

  Copy-Item -LiteralPath (Join-Path $deliverable $portableName) -Destination $staging
  foreach ($name in $rootDocumentNames) {
    Copy-Item -LiteralPath (Join-Path $deliverable $name) -Destination $staging
  }

  $innerLines = Get-ChildItem -LiteralPath $staging -File | Sort-Object Name | ForEach-Object {
    $hash = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    "$hash  $($_.Name)"
  }
  [System.IO.File]::WriteAllLines((Join-Path $staging "SHA256SUMS.txt"), $innerLines)

  $sharePath = Join-Path $deliverable $shareName
  Compress-Archive -Path (Join-Path $staging "*") -DestinationPath $sharePath -CompressionLevel Optimal
  $rootSharePath = Join-Path $releaseRoot $shareName
  Copy-Item -LiteralPath $sharePath -Destination $rootSharePath -Force

  $outerLines = Get-ChildItem -LiteralPath $deliverable -File | Sort-Object Name | ForEach-Object {
    $hash = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    "$hash  $($_.Name)"
  }
  [System.IO.File]::WriteAllLines((Join-Path $deliverable "SHA256SUMS.txt"), $outerLines)

  $rootManifestTargets = @(
    (Join-Path $releaseRoot $setupName),
    (Join-Path $releaseRoot $blockmapName),
    (Join-Path $releaseRoot $portableName),
    $rootSharePath
  ) + @($rootDocumentNames | ForEach-Object {
    Join-Path $releaseRoot $_
  })
  $releasePrefix = [System.IO.Path]::GetFullPath($releaseRoot).TrimEnd("\") + "\"
  $rootLines = $rootManifestTargets | ForEach-Object {
    $hash = (Get-FileHash -LiteralPath $_ -Algorithm SHA256).Hash.ToLowerInvariant()
    $full = [System.IO.Path]::GetFullPath($_)
    if (-not $full.StartsWith($releasePrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
      throw "Release manifest target escaped the release directory: $full"
    }
    $relative = $full.Substring($releasePrefix.Length).Replace("\", "/")
    "$hash  $relative"
  }
  [System.IO.File]::WriteAllLines((Join-Path $releaseRoot "SHA256SUMS.txt"), $rootLines)
  Write-Host "Shareable release created at $deliverable"
} finally {
  if (Test-Path -LiteralPath $staging) {
    Remove-Item -LiteralPath $staging -Recurse -Force
  }
}
