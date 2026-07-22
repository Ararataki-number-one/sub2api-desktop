import { createHash, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { constants, promises as fs } from "node:fs";
import path from "node:path";

const SUPPORT_FILES = Object.freeze(["manifest.json", "report.md", "snapshot.json"]);
const SUPPORT_DIRECTORY = /^Sub2API-Desktop-Support-\d{8}-\d{6}Z-[0-9a-f]{6}(?:-\d+)?$/;
const MAX_FILE_BYTES = 3 * 1024 * 1024;
const ARCHIVE_TIMEOUT_MS = 60_000;

const CREATE_ARCHIVE_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$source = [System.IO.Path]::GetFullPath($env:SUB2API_SUPPORT_SOURCE)
$target = [System.IO.Path]::GetFullPath($env:SUB2API_SUPPORT_TARGET)
$names = @('manifest.json', 'report.md', 'snapshot.json')
if (Test-Path -LiteralPath $target) { throw 'support archive target already exists' }
$archive = [System.IO.Compression.ZipFile]::Open($target, [System.IO.Compression.ZipArchiveMode]::Create)
try {
  foreach ($name in $names) {
    $file = Join-Path $source $name
    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
      $archive,
      $file,
      $name,
      [System.IO.Compression.CompressionLevel]::Optimal
    ) | Out-Null
  }
} finally {
  $archive.Dispose()
}
$verified = [System.IO.Compression.ZipFile]::OpenRead($target)
try {
  $actual = @($verified.Entries | ForEach-Object { $_.FullName } | Sort-Object)
  if (($actual -join '|') -ne (($names | Sort-Object) -join '|')) {
    throw 'support archive entries are invalid'
  }
} finally {
  $verified.Dispose()
}
`;

export interface SupportArchiveResult {
  path: string;
  sha256: string;
  bytes: number;
}

function containedChild(root: string, candidate: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return Boolean(relative) && !relative.startsWith("..") && !path.isAbsolute(relative);
}

async function validateSupportDirectory(directory: string): Promise<void> {
  const stat = await fs.lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || !SUPPORT_DIRECTORY.test(path.basename(directory))) {
    throw new Error("support-archive-source-invalid");
  }
  const entries = (await fs.readdir(directory)).sort();
  if (entries.length !== SUPPORT_FILES.length || entries.some((entry, index) => entry !== SUPPORT_FILES[index])) {
    throw new Error("support-archive-files-invalid");
  }
  for (const name of SUPPORT_FILES) {
    const file = path.join(directory, name);
    if (!containedChild(directory, file)) throw new Error("support-archive-file-path-invalid");
    const fileStat = await fs.lstat(file);
    if (!fileStat.isFile() || fileStat.isSymbolicLink() || fileStat.size > MAX_FILE_BYTES) {
      throw new Error("support-archive-file-invalid");
    }
  }
}

async function unusedArchivePath(outputRoot: string, baseName: string): Promise<string> {
  for (let suffix = 1; suffix < 10_000; suffix += 1) {
    const name = suffix === 1 ? `${baseName}.zip` : `${baseName}-${suffix}.zip`;
    const candidate = path.join(outputRoot, name);
    if (!containedChild(outputRoot, candidate)) throw new Error("support-archive-target-invalid");
    if (!(await fs.lstat(candidate).then(() => true).catch(() => false))) return candidate;
  }
  throw new Error("support-archive-target-exhausted");
}

function runArchiveProcess(source: string, target: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn("powershell.exe", [
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-Command",
      CREATE_ARCHIVE_SCRIPT,
    ], {
      windowsHide: true,
      shell: false,
      stdio: "ignore",
      env: {
        ...process.env,
        SUB2API_SUPPORT_SOURCE: source,
        SUB2API_SUPPORT_TARGET: target,
      },
    });
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve();
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(new Error("support-archive-timeout"));
    }, ARCHIVE_TIMEOUT_MS);
    child.once("error", () => finish(new Error("support-archive-powershell-unavailable")));
    child.once("close", (code) => finish(code === 0 ? undefined : new Error("support-archive-powershell-failed")));
  });
}

export async function createSupportArchive(sourceDirectory: string, outputRoot: string): Promise<SupportArchiveResult> {
  const source = path.resolve(sourceDirectory);
  const output = path.resolve(outputRoot);
  await validateSupportDirectory(source);
  await fs.mkdir(output, { recursive: true });
  const outputStat = await fs.lstat(output);
  if (!outputStat.isDirectory() || outputStat.isSymbolicLink()) throw new Error("support-archive-output-invalid");

  const target = await unusedArchivePath(output, path.basename(source));
  const temporary = path.join(output, `.${path.basename(target)}.${randomBytes(4).toString("hex")}.tmp.zip`);
  if (!containedChild(output, temporary)) throw new Error("support-archive-temporary-path-invalid");
  try {
    await runArchiveProcess(source, temporary);
    const temporaryStat = await fs.lstat(temporary);
    if (!temporaryStat.isFile() || temporaryStat.isSymbolicLink() || temporaryStat.size <= 0) {
      throw new Error("support-archive-output-invalid");
    }
    await fs.copyFile(temporary, target, constants.COPYFILE_EXCL);
  } finally {
    await fs.rm(temporary, { force: true });
  }
  const content = await fs.readFile(target);
  return {
    path: target,
    sha256: createHash("sha256").update(content).digest("hex"),
    bytes: content.byteLength,
  };
}
