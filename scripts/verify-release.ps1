[CmdletBinding()]
param(
  [string]$ReleaseRoot = "",
  [string]$ExpectedTag = $env:GITHUB_REF_NAME,
  [switch]$RequireAuthenticode,
  [switch]$AllowConfiguredUpdateChannel,
  [switch]$SkipPackagedSafe
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

$projectRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
if ([string]::IsNullOrWhiteSpace($ReleaseRoot)) {
  $ReleaseRoot = Join-Path $projectRoot "release"
}
$releaseRootPath = (Resolve-Path -LiteralPath $ReleaseRoot).Path
$packagePath = Join-Path $projectRoot "package.json"
$package = Get-Content -LiteralPath $packagePath -Raw -Encoding utf8 | ConvertFrom-Json
$version = [string]$package.version
$arch = "x64"

if ($version -notmatch '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$') {
  throw "package.json version must be stable SemVer: $version"
}
if ([string]$package.engines.node -ne ">=22.12 <25") {
  throw "package.json engines.node must remain >=22.12 <25"
}
if ([string]$package.packageManager -ne "pnpm@11.9.0") {
  throw "package.json packageManager must remain pnpm@11.9.0"
}
if (-not [string]::IsNullOrWhiteSpace($ExpectedTag) -and $ExpectedTag -ne "v$version") {
  throw "Release tag $ExpectedTag does not match package version v$version"
}

$changelog = Get-Content -LiteralPath (Join-Path $projectRoot "CHANGELOG.md") -Raw -Encoding utf8
if ($changelog -notmatch "(?m)^## $([regex]::Escape($version)) - [0-9]{4}-[0-9]{2}-[0-9]{2}$") {
  throw "CHANGELOG.md does not contain a dated $version release heading"
}

$setupName = "Sub2API-Desktop-Setup-$version-$arch.exe"
$blockmapName = "$setupName.blockmap"
$portableName = "Sub2API-Desktop-Portable-$version-$arch.exe"
$shareName = "Sub2API-Desktop-Share-$version-$arch.zip"
$deliverableName = "Sub2API-Desktop-$version-$arch"
$deliverable = Join-Path $releaseRootPath $deliverableName
$documentNames = @(
  "QUICK_START_zh-CN.md",
  "QUICK_START_en.md",
  "THIRD_PARTY_NOTICES.md",
  "BUILD-INFO.txt"
)
$application = Join-Path $releaseRootPath "win-unpacked\Sub2API Desktop.exe"
$packagedResourceRoot = Join-Path $releaseRootPath "win-unpacked\resources"
$asarPath = Join-Path $packagedResourceRoot "app.asar"
$asarCommand = Join-Path $projectRoot "node_modules\.bin\asar.CMD"
$sourceChannelPath = Join-Path $projectRoot "resources\release-channel.json"
$embeddedChannelPath = Join-Path $packagedResourceRoot "release-channel.json"
$embeddedTrustedKeysPath = Join-Path $packagedResourceRoot "trusted-update-keys.json"

function Assert-File([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
    throw "Missing release file: $Path"
  }
}

function Get-NormalizedRelativePath([string]$Value) {
  return $Value.Replace("\", "/").TrimStart([char[]]@("/", "\"))
}

function Assert-SameSet([string[]]$Actual, [string[]]$Expected, [string]$Label) {
  $actualSorted = @($Actual | Sort-Object -Unique)
  $expectedSorted = @($Expected | Sort-Object -Unique)
  $difference = @(Compare-Object -ReferenceObject $expectedSorted -DifferenceObject $actualSorted)
  if ($difference.Count -gt 0) {
    $rendered = ($difference | ForEach-Object { "$($_.SideIndicator) $($_.InputObject)" }) -join "; "
    throw "$Label does not cover the expected files: $rendered"
  }
}

function Assert-HashManifest(
  [string]$ManifestPath,
  [string]$BasePath,
  [string[]]$ExpectedEntries
) {
  Assert-File $ManifestPath
  $baseFull = (Resolve-Path -LiteralPath $BasePath).Path
  $basePrefix = $baseFull.TrimEnd([char[]]@("/", "\")) + [System.IO.Path]::DirectorySeparatorChar
  $seen = @{}
  $lineNumber = 0
  foreach ($line in Get-Content -LiteralPath $ManifestPath -Encoding utf8) {
    $lineNumber += 1
    if ($line -notmatch '^([a-f0-9]{64})  (.+)$') {
      throw "Invalid SHA-256 manifest line $lineNumber in $ManifestPath"
    }
    $expectedHash = $Matches[1]
    $manifestValue = $Matches[2]
    if ([string]::IsNullOrWhiteSpace($manifestValue) -or [System.IO.Path]::IsPathRooted($manifestValue)) {
      throw "Unsafe path in SHA-256 manifest: $manifestValue"
    }
    $relative = $manifestValue.Replace("\", "/")
    $candidate = [System.IO.Path]::GetFullPath((Join-Path $baseFull $relative.Replace("/", [System.IO.Path]::DirectorySeparatorChar)))
    if (-not $candidate.StartsWith($basePrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
      throw "SHA-256 manifest path escapes its release directory: $relative"
    }
    if ($seen.ContainsKey($relative)) {
      throw "Duplicate SHA-256 manifest entry: $relative"
    }
    Assert-File $candidate
    $actualHash = (Get-FileHash -LiteralPath $candidate -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actualHash -ne $expectedHash) {
      throw "SHA-256 mismatch for $relative"
    }
    $seen[$relative] = $true
  }
  Assert-SameSet @($seen.Keys) @($ExpectedEntries | ForEach-Object { Get-NormalizedRelativePath $_ }) $ManifestPath
}

foreach ($path in @(
  (Join-Path $releaseRootPath $setupName),
  (Join-Path $releaseRootPath $blockmapName),
  (Join-Path $releaseRootPath $portableName),
  (Join-Path $releaseRootPath $shareName),
  $application,
  $asarPath,
  $asarCommand,
  $sourceChannelPath,
  (Join-Path $packagedResourceRoot "sub2api-manager.sh"),
  (Join-Path $packagedResourceRoot "upstream-compatibility.json"),
  (Join-Path $packagedResourceRoot "docs\QUICK_START_zh-CN.md"),
  (Join-Path $packagedResourceRoot "docs\QUICK_START_en.md"),
  (Join-Path $packagedResourceRoot "THIRD_PARTY_NOTICES.md"),
  (Join-Path $deliverable $shareName),
  (Join-Path $releaseRootPath "SHA256SUMS.txt"),
  (Join-Path $deliverable "SHA256SUMS.txt"),
  (Join-Path $releaseRootPath "RELEASE_NOTES.md")
) + @($documentNames | ForEach-Object { Join-Path $releaseRootPath $_ })) {
  Assert-File $path
}

$sourceChannel = Get-Content -LiteralPath $sourceChannelPath -Raw -Encoding utf8 | ConvertFrom-Json
$manifestUrl = [string]$sourceChannel.manifestUrl
if ($AllowConfiguredUpdateChannel) {
  Assert-File $embeddedChannelPath
  Assert-File $embeddedTrustedKeysPath
  $embeddedChannel = Get-Content -LiteralPath $embeddedChannelPath -Raw -Encoding utf8 | ConvertFrom-Json
  $manifestUrl = [string]$embeddedChannel.manifestUrl
  if ([string]::IsNullOrWhiteSpace($manifestUrl)) {
    throw "Configured desktop update builds must embed a non-empty manifest URL"
  }
} else {
  if (-not [string]::IsNullOrWhiteSpace($manifestUrl)) {
    throw "Desktop self-update must remain disabled until a maintainer-owned release repository is configured"
  }
  foreach ($path in @($embeddedChannelPath, $embeddedTrustedKeysPath)) {
    if (Test-Path -LiteralPath $path) {
      throw "Disabled desktop updater resource must not be packaged: $path"
    }
  }
  if (Test-Path -LiteralPath (Join-Path $releaseRootPath "update-manifest.json")) {
    throw "Unexpected update-manifest.json: this release has no configured desktop update channel"
  }
}

$asarOutput = @()
Push-Location $projectRoot
try {
  $asarOutput = @(& $asarCommand list $asarPath 2>&1)
  if ($LASTEXITCODE -ne 0) {
    throw "Unable to list packaged ASAR contents: $($asarOutput -join [Environment]::NewLine)"
  }
} finally {
  Pop-Location
}

$asarEntries = @($asarOutput | ForEach-Object { Get-NormalizedRelativePath ([string]$_).Trim() } | Where-Object { $_ })
if ($asarEntries.Count -eq 0) {
  throw "Packaged ASAR is empty"
}
$allowedAsarRoots = @("dist-electron", "dist-renderer", "package.json")
foreach ($entry in $asarEntries) {
  $root = ($entry -split '/', 2)[0]
  if ($allowedAsarRoots -notcontains $root) {
    throw "Unexpected ASAR entry outside the compiled allowlist: $entry"
  }
  if ($entry -match '(?i)\.map$|(^|/)(\.env|settings\.json|tests?|src|resources|\.git)(/|$)|\.(pem|pfx|key|dump|sql|log)$') {
    throw "Sensitive or source-only ASAR entry is not allowed: $entry"
  }
}
foreach ($requiredEntry in @(
  "package.json",
  "dist-electron/main.js",
  "dist-electron/preload.cjs",
  "dist-electron/account-health-service.js",
  "dist-electron/diagnostic-format.js",
  "dist-electron/docker-registry.js",
  "dist-electron/environment-installer.js",
  "dist-electron/environment-policy.js",
  "dist-electron/official-release.js",
  "dist-electron/ops-metrics-service.js",
  "dist-electron/preflight-service.js",
  "dist-electron/self-check-orchestrator.js",
  "dist-electron/self-check-service.js",
  "dist-renderer/index.html"
)) {
  if ($asarEntries -notcontains $requiredEntry) {
    throw "Required ASAR entry is missing: $requiredEntry"
  }
}
$updaterEntry = "dist-electron/update-service.js"
if ($AllowConfiguredUpdateChannel) {
  if ($asarEntries -notcontains $updaterEntry) {
    throw "Configured desktop update build is missing $updaterEntry"
  }
} elseif ($asarEntries -contains $updaterEntry) {
  throw "Disabled desktop updater module must not be packaged: $updaterEntry"
}

$sourceManagerScript = Join-Path $projectRoot "resources\sub2api-manager.sh"
$packagedManagerScript = Join-Path $packagedResourceRoot "sub2api-manager.sh"
$sourceManagerHash = (Get-FileHash -LiteralPath $sourceManagerScript -Algorithm SHA256).Hash.ToLowerInvariant()
$packagedManagerHash = (Get-FileHash -LiteralPath $packagedManagerScript -Algorithm SHA256).Hash.ToLowerInvariant()
if ($sourceManagerHash -ne $packagedManagerHash) {
  throw "Packaged manager script does not match the verified source script"
}
$wslManagerSource = Get-Content -LiteralPath (Join-Path $projectRoot "electron\wsl-manager.ts") -Raw -Encoding utf8
if ($wslManagerSource -notmatch 'MANAGER_SCRIPT_SHA256\s*=\s*"([a-f0-9]{64})"') {
  throw "Unable to find the runtime manager script hash in wsl-manager.ts"
}
if ($Matches[1] -ne $sourceManagerHash) {
  throw "Runtime manager script hash does not match resources/sub2api-manager.sh"
}

if (-not $SkipPackagedSafe) {
  $previousExecutable = $env:SUB2API_DESKTOP_TEST_EXECUTABLE
  $env:SUB2API_DESKTOP_TEST_EXECUTABLE = $application
  Push-Location $projectRoot
  try {
    & pnpm test:packaged:safe
    if ($LASTEXITCODE -ne 0) {
      throw "Packaged safe-start integration test failed"
    }
  } finally {
    Pop-Location
    $env:SUB2API_DESKTOP_TEST_EXECUTABLE = $previousExecutable
  }
}

$rootEntries = @(
  $setupName,
  $blockmapName,
  $portableName,
  $shareName
) + $documentNames
Assert-HashManifest (Join-Path $releaseRootPath "SHA256SUMS.txt") $releaseRootPath $rootEntries

$deliverableEntries = @(
  $setupName,
  $blockmapName,
  $portableName,
  $shareName
) + $documentNames
Assert-HashManifest (Join-Path $deliverable "SHA256SUMS.txt") $deliverable $deliverableEntries
$actualDeliverableEntries = @(Get-ChildItem -LiteralPath $deliverable -File | ForEach-Object Name)
Assert-SameSet $actualDeliverableEntries @($deliverableEntries + "SHA256SUMS.txt") "Versioned release directory"
if (@(Get-ChildItem -LiteralPath $deliverable -Directory).Count -gt 0) {
  throw "Versioned release directory must not contain nested directories"
}

$verifyRoot = Join-Path $releaseRootPath ".verify-release-$PID"
if (Test-Path -LiteralPath $verifyRoot) {
  Remove-Item -LiteralPath $verifyRoot -Recurse -Force
}
New-Item -ItemType Directory -Path $verifyRoot | Out-Null
try {
  Expand-Archive -LiteralPath (Join-Path $deliverable $shareName) -DestinationPath $verifyRoot
  $shareEntries = @($portableName) + $documentNames
  Assert-HashManifest (Join-Path $verifyRoot "SHA256SUMS.txt") $verifyRoot $shareEntries
  $extractedEntries = @(Get-ChildItem -LiteralPath $verifyRoot -File | ForEach-Object Name)
  Assert-SameSet $extractedEntries @($shareEntries + "SHA256SUMS.txt") "Share ZIP"
  if (@(Get-ChildItem -LiteralPath $verifyRoot -Directory).Count -gt 0) {
    throw "Share ZIP must not contain nested directories"
  }
} finally {
  if (Test-Path -LiteralPath $verifyRoot) {
    Remove-Item -LiteralPath $verifyRoot -Recurse -Force
  }
}

$signatureTargets = @(
  $application,
  (Join-Path $releaseRootPath $setupName),
  (Join-Path $releaseRootPath $portableName)
)
$signatures = @(Get-AuthenticodeSignature $signatureTargets)
$invalidSignatures = @($signatures | Where-Object { $_.Status -notin @("Valid", "NotSigned") })
if ($invalidSignatures.Count -gt 0) {
  $summary = ($invalidSignatures | ForEach-Object { "$([System.IO.Path]::GetFileName($_.Path))=$($_.Status)" }) -join ", "
  throw "Release contains invalid Authenticode signatures: $summary"
}
$validSignatureCount = @($signatures | Where-Object Status -eq "Valid").Count
if ($validSignatureCount -ne 0 -and $validSignatureCount -ne $signatures.Count) {
  throw "Release is only partially Authenticode-signed"
}
if ($RequireAuthenticode -and $validSignatureCount -ne $signatures.Count) {
  throw "Authenticode is required, but one or more release executables are unsigned"
}

$signatureState = if ($validSignatureCount -eq $signatures.Count) { "signed" } else { "unsigned" }
$updateState = if ([string]::IsNullOrWhiteSpace($manifestUrl)) { "disabled" } else { "configured" }
Write-Host "Release verification passed: version=$version, signature=$signatureState, desktopUpdate=$updateState"
