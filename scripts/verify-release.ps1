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
if ([string]$package.engines.node -ne ">=22.13 <25") {
  throw "package.json engines.node must remain >=22.13 <25"
}
if ([string]$package.packageManager -ne "pnpm@11.9.0") {
  throw "package.json packageManager must remain pnpm@11.9.0"
}
if (-not [string]::IsNullOrWhiteSpace($ExpectedTag) -and $ExpectedTag -ne "v$version") {
  throw "Release tag $ExpectedTag does not match package version v$version"
}

$changelog = Get-Content -LiteralPath (Join-Path $projectRoot "CHANGELOG.md") -Raw -Encoding utf8
if ($changelog -notmatch "(?m)^## $([regex]::Escape($version)) - [0-9]{4}-[0-9]{2}-[0-9]{2}\r?$") {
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
  "AI_HANDOFF.md",
  "SUPPORT.md",
  "SECURITY.md",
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
$sourceBuildInfoPath = Join-Path $projectRoot "resources\build-info.json"
$packagedBuildInfoPath = Join-Path $packagedResourceRoot "build-info.json"
$packagedResourceMappings = @(
  @{ Source = (Join-Path $projectRoot "resources\sub2api-manager.sh"); Packaged = (Join-Path $packagedResourceRoot "sub2api-manager.sh") },
  @{ Source = (Join-Path $projectRoot "resources\setup-runtime.sh"); Packaged = (Join-Path $packagedResourceRoot "setup-runtime.sh") },
  @{ Source = (Join-Path $projectRoot "resources\setup-policy.json"); Packaged = (Join-Path $packagedResourceRoot "setup-policy.json") },
  @{ Source = $sourceBuildInfoPath; Packaged = $packagedBuildInfoPath },
  @{ Source = (Join-Path $projectRoot "resources\diagnostic-codebook.json"); Packaged = (Join-Path $packagedResourceRoot "diagnostic-codebook.json") },
  @{ Source = (Join-Path $projectRoot "resources\remediation-policy.json"); Packaged = (Join-Path $packagedResourceRoot "remediation-policy.json") },
  @{ Source = (Join-Path $projectRoot "resources\upstream-compatibility.json"); Packaged = (Join-Path $packagedResourceRoot "upstream-compatibility.json") },
  @{ Source = (Join-Path $projectRoot "docs\schemas\diagnostic-bundle-v4.schema.json"); Packaged = (Join-Path $packagedResourceRoot "docs\schemas\diagnostic-bundle-v4.schema.json") },
  @{ Source = (Join-Path $projectRoot "docs\AI_HANDOFF.md"); Packaged = (Join-Path $packagedResourceRoot "docs\AI_HANDOFF.md") },
  @{ Source = (Join-Path $projectRoot "docs\QUICK_START_zh-CN.md"); Packaged = (Join-Path $packagedResourceRoot "docs\QUICK_START_zh-CN.md") },
  @{ Source = (Join-Path $projectRoot "docs\QUICK_START_en.md"); Packaged = (Join-Path $packagedResourceRoot "docs\QUICK_START_en.md") },
  @{ Source = (Join-Path $projectRoot "THIRD_PARTY_NOTICES.md"); Packaged = (Join-Path $packagedResourceRoot "THIRD_PARTY_NOTICES.md") }
)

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

$requiredReleasePaths = @(
  (Join-Path $releaseRootPath $setupName),
  (Join-Path $releaseRootPath $blockmapName),
  (Join-Path $releaseRootPath $portableName),
  (Join-Path $releaseRootPath $shareName),
  $application,
  $asarPath,
  $asarCommand,
  $sourceChannelPath,
  (Join-Path $deliverable $shareName),
  (Join-Path $releaseRootPath "SHA256SUMS.txt"),
  (Join-Path $deliverable "SHA256SUMS.txt"),
  (Join-Path $releaseRootPath "RELEASE_NOTES.md")
) + @($documentNames | ForEach-Object { Join-Path $releaseRootPath $_ }) + @($packagedResourceMappings | ForEach-Object { $_.Source; $_.Packaged })
foreach ($path in $requiredReleasePaths) {
  Assert-File $path
}

foreach ($mapping in $packagedResourceMappings) {
  $sourceHash = (Get-FileHash -LiteralPath $mapping.Source -Algorithm SHA256).Hash.ToLowerInvariant()
  $packagedHash = (Get-FileHash -LiteralPath $mapping.Packaged -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($sourceHash -ne $packagedHash) {
    throw "Packaged resource differs from source: $($mapping.Packaged)"
  }
}

$sourceBuildInfo = Get-Content -LiteralPath $sourceBuildInfoPath -Raw -Encoding utf8 | ConvertFrom-Json
$packagedBuildInfo = Get-Content -LiteralPath $packagedBuildInfoPath -Raw -Encoding utf8 | ConvertFrom-Json
if ([int]$sourceBuildInfo.schemaVersion -ne 1 -or [int]$packagedBuildInfo.schemaVersion -ne 1) {
  throw "Build provenance schema must be version 1"
}
$expectedRepository = "https://github.com/Ararataki-number-one/sub2api-desktop"
if ([string]$sourceBuildInfo.repositoryUrl -ne $expectedRepository -or [string]$packagedBuildInfo.repositoryUrl -ne $expectedRepository) {
  throw "Build provenance repository does not match the maintained GitHub repository"
}
if ([string]$sourceBuildInfo.appVersion -ne $version -or [string]$packagedBuildInfo.appVersion -ne $version) {
  throw "Build provenance version does not match package.json"
}
if (-not [string]::IsNullOrWhiteSpace($ExpectedTag)) {
  $commit = [string]$sourceBuildInfo.commit
  $tag = [string]$sourceBuildInfo.tag
  if ([string]$sourceBuildInfo.channel -ne "release" -or $commit -notmatch '^[a-f0-9]{40}$' -or $tag -ne $ExpectedTag) {
    throw "Tagged builds require release-channel provenance with the exact tag and full commit SHA"
  }
  if ([string]$sourceBuildInfo.releaseUrl -ne "$expectedRepository/releases/tag/$ExpectedTag") {
    throw "Build provenance Release URL is inconsistent"
  }
  if ([string]$sourceBuildInfo.sourceUrl -ne "$expectedRepository/tree/$commit") {
    throw "Build provenance source URL is inconsistent"
  }
  $builtAt = [DateTimeOffset]::MinValue
  if (-not [DateTimeOffset]::TryParse([string]$sourceBuildInfo.builtAt, [ref]$builtAt)) {
    throw "Tagged builds require a valid provenance build timestamp"
  }
} elseif ([string]$sourceBuildInfo.channel -notin @("development", "release")) {
  throw "Build provenance channel must be development or release"
}

$publishedBuildInfo = Get-Content -LiteralPath (Join-Path $releaseRootPath "BUILD-INFO.txt") -Raw -Encoding utf8
foreach ($requiredLine in @(
  "Sub2API Desktop $version",
  "Source repository: $expectedRepository",
  "Source channel: $([string]$sourceBuildInfo.channel)"
)) {
  if (-not $publishedBuildInfo.Contains($requiredLine)) {
    throw "BUILD-INFO.txt is missing required provenance: $requiredLine"
  }
}
if (-not [string]::IsNullOrWhiteSpace([string]$sourceBuildInfo.commit) -and -not $publishedBuildInfo.Contains("Source commit: $([string]$sourceBuildInfo.commit)")) {
  throw "BUILD-INFO.txt is missing the exact source commit"
}
if (-not [string]::IsNullOrWhiteSpace($ExpectedTag)) {
  foreach ($entry in @(
    @{ Label = "Source tag"; Value = [string]$sourceBuildInfo.tag },
    @{ Label = "Release URL"; Value = [string]$sourceBuildInfo.releaseUrl },
    @{ Label = "Source URL"; Value = [string]$sourceBuildInfo.sourceUrl },
    @{ Label = "Built at"; Value = [string]$sourceBuildInfo.builtAt }
  )) {
    if (-not $publishedBuildInfo.Contains("$($entry.Label): $($entry.Value)")) {
      throw "BUILD-INFO.txt is missing exact release provenance: $($entry.Label)"
    }
  }
}

$releaseNotes = Get-Content -LiteralPath (Join-Path $releaseRootPath "RELEASE_NOTES.md") -Raw -Encoding utf8
foreach ($phrase in @(
  "Automatic setup",
  "Conversation diagnosis",
  "AI support bundle v4",
  "Build provenance",
  "30-second uninterrupted frontend warm-up",
  "does not clear HTTP cache, CacheStorage, or Service Worker data",
  "Desktop self-update: disabled"
)) {
  if (-not $releaseNotes.Contains($phrase)) {
    throw "RELEASE_NOTES.md is missing the required release statement: $phrase"
  }
}
if (-not [string]::IsNullOrWhiteSpace($ExpectedTag)) {
  foreach ($entry in @(
    @{ Label = "Source repository"; Value = $expectedRepository },
    @{ Label = "Source commit"; Value = [string]$sourceBuildInfo.commit },
    @{ Label = "Source tag"; Value = [string]$sourceBuildInfo.tag },
    @{ Label = "Release URL"; Value = [string]$sourceBuildInfo.releaseUrl },
    @{ Label = "Source URL"; Value = [string]$sourceBuildInfo.sourceUrl }
  )) {
    if (-not $releaseNotes.Contains("$($entry.Label): $($entry.Value)")) {
      throw "RELEASE_NOTES.md is missing exact release provenance: $($entry.Label)"
    }
  }
}
foreach ($guide in @(
  (Join-Path $releaseRootPath "QUICK_START_zh-CN.md"),
  (Join-Path $releaseRootPath "QUICK_START_en.md")
)) {
  $guideContent = Get-Content -LiteralPath $guide -Raw -Encoding utf8
  if (-not $guideContent.Contains("Sub2API Desktop $version") -or -not $guideContent.Contains("snapshot.json") -or -not $guideContent.Contains("manifest.json")) {
    throw "Quick-start guide is missing the current version or v4 support-bundle guidance: $guide"
  }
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
  "dist-electron/api-observation-gateway.js",
  "dist-electron/atomic-settings-file.js",
  "dist-electron/build-provenance.js",
  "dist-electron/ccswitch-url.js",
  "dist-electron/conversation-classifier.js",
  "dist-electron/diagnostic-bundle-v4.js",
  "dist-electron/diagnostic-format.js",
  "dist-electron/docker-registry.js",
  "dist-electron/environment-installer.js",
  "dist-electron/environment-policy.js",
  "dist-electron/managed-wsl-installer.js",
  "dist-electron/latest-failure-coordinator.js",
  "dist-electron/official-release.js",
  "dist-electron/ops-metrics-service.js",
  "dist-electron/preflight-service.js",
  "dist-electron/remediation-policy.js",
  "dist-electron/self-check-orchestrator.js",
  "dist-electron/self-check-service.js",
  "dist-electron/setup-failure-codebook.js",
  "dist-electron/setup-journal.js",
  "dist-electron/setup-journal-recovery.js",
  "dist-electron/setup-network.js",
  "dist-electron/setup-orchestrator.js",
  "dist-electron/support-archive.js",
  "dist-electron/web-surface-health.js",
  "dist-electron/windows-prerequisites.js",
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

$sourceSetupScript = Join-Path $projectRoot "resources\setup-runtime.sh"
$sourceSetupHash = (Get-FileHash -LiteralPath $sourceSetupScript -Algorithm SHA256).Hash.ToLowerInvariant()
$managedInstallerSource = Get-Content -LiteralPath (Join-Path $projectRoot "electron\managed-wsl-installer.ts") -Raw -Encoding utf8
if ($managedInstallerSource -notmatch 'SETUP_RUNTIME_SHA256\s*=\s*"([a-f0-9]{64})"') {
  throw "Unable to find the setup runtime script hash in managed-wsl-installer.ts"
}
if ($Matches[1] -ne $sourceSetupHash) {
  throw "Setup runtime script hash does not match resources/setup-runtime.sh"
}

$privacyRoot = Join-Path $releaseRootPath ".verify-privacy-$PID"
if (Test-Path -LiteralPath $privacyRoot) {
  Remove-Item -LiteralPath $privacyRoot -Recurse -Force
}
New-Item -ItemType Directory -Path $privacyRoot | Out-Null
try {
  Push-Location $projectRoot
  try {
    $extractOutput = @(& $asarCommand extract $asarPath $privacyRoot 2>&1)
    if ($LASTEXITCODE -ne 0) {
      throw "Unable to extract packaged ASAR for privacy scanning: $($extractOutput -join [Environment]::NewLine)"
    }
  } finally {
    Pop-Location
  }

  $privacyFiles = @(
    Get-ChildItem -LiteralPath $privacyRoot -Recurse -File
  ) + @($packagedResourceMappings | ForEach-Object { Get-Item -LiteralPath $_.Packaged }) + @(
    $documentNames | ForEach-Object { Get-Item -LiteralPath (Join-Path $releaseRootPath $_) }
    Get-Item -LiteralPath (Join-Path $releaseRootPath "RELEASE_NOTES.md")
  )
  $privacyPatterns = @(
    @{ Label = "private key material"; Pattern = '-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----' },
    @{ Label = "live-looking provider token"; Pattern = '(?i)\b(?:sk|ghp|github_pat|xox[baprs])[-_][A-Za-z0-9_-]{20,}\b' },
    @{ Label = "live-looking bearer token"; Pattern = '(?i)\bBearer\s+[A-Za-z0-9._~+/=-]{24,}' },
    @{ Label = "credential-bearing connection string"; Pattern = '(?i)\b(?:postgres(?:ql)?|redis|mongodb(?:\+srv)?)://[^/\s:@]+:[^@\s/]+@' }
  )
  $profileVariants = @(
    [string]$env:USERPROFILE,
    ([string]$env:USERPROFILE).Replace("\", "/")
  ) | Where-Object { -not [string]::IsNullOrWhiteSpace($_) }
  foreach ($file in $privacyFiles) {
    $content = [System.IO.File]::ReadAllText($file.FullName)
    foreach ($candidate in $privacyPatterns) {
      if ($content -match $candidate.Pattern) {
        throw "Packaged privacy scan found $($candidate.Label) in $($file.FullName)"
      }
    }
    foreach ($profile in $profileVariants) {
      if ($content.IndexOf($profile, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
        throw "Packaged privacy scan found the build user's profile path in $($file.FullName)"
      }
    }
  }
} finally {
  if (Test-Path -LiteralPath $privacyRoot) {
    Remove-Item -LiteralPath $privacyRoot -Recurse -Force
  }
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
