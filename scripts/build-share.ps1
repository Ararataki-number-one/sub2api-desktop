$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

$projectRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$releaseRoot = Join-Path $projectRoot "release"
$package = Get-Content -LiteralPath (Join-Path $projectRoot "package.json") -Raw | ConvertFrom-Json
$version = [string]$package.version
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
    "This is an independent community client, not an official Sub2API release.",
    "Desktop self-update: disabled; the public repository exists, but a signed update channel is not configured."
  ) + $signatureLines
  [System.IO.File]::WriteAllLines((Join-Path $deliverable "BUILD-INFO.txt"), $buildInfo)

  $rootDocumentNames = @(
    "QUICK_START_zh-CN.md",
    "QUICK_START_en.md",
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
- Requirements: WSL and Docker; Clash/socat are needed only for Clash proxy mode
- Self-check: quick mode covers the local runtime, authenticated aggregate account counts and upstream quality; full mode also verifies the official GitHub/Docker update chain
- Environment assistance: only fixed official documentation links and visible allowlisted Ubuntu/Debian package steps are available; Docker Desktop is not supported
- Security: old non-loopback API bindings are reported, the packaged WSL manager script is SHA-256 checked at runtime, and diagnostic reports exclude chat history, account details and raw container logs
- Desktop self-update: disabled because a signed GitHub Release update channel is not configured
- Sub2API update reports: metadata-only; exact GitHub Release identity and Docker registry digest checks do not pull images, run containers, or change the deployment
- Upgrade impact: an explicitly confirmed Sub2API image update can briefly interrupt API requests

Verify the downloaded file against SHA256SUMS.txt before running it. The Share ZIP contains the portable client, both quick-start guides, BUILD-INFO.txt, notices, and an internal checksum manifest.

Upstream: https://github.com/Wei-Shaw/sub2api
Upstream license: https://github.com/Wei-Shaw/sub2api/blob/main/LICENSE
"@
  [System.IO.File]::WriteAllText((Join-Path $releaseRoot "RELEASE_NOTES.md"), $releaseNotes)

  Copy-Item -LiteralPath (Join-Path $deliverable $portableName) -Destination $staging
  Copy-Item -LiteralPath (Join-Path $deliverable "QUICK_START_zh-CN.md") -Destination $staging
  Copy-Item -LiteralPath (Join-Path $deliverable "QUICK_START_en.md") -Destination $staging
  Copy-Item -LiteralPath (Join-Path $deliverable "THIRD_PARTY_NOTICES.md") -Destination $staging
  Copy-Item -LiteralPath (Join-Path $deliverable "BUILD-INFO.txt") -Destination $staging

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
