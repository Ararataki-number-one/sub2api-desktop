import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";

export interface TextGeneration<T> {
  value: T;
  source: "primary" | "backup";
}

/** Runs mutations in call order, while allowing a failed mutation to be retried. */
export class SerialMutationQueue {
  private tail: Promise<void> = Promise.resolve();

  run<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.tail.then(operation);
    this.tail = result.then(() => undefined, () => undefined);
    return result;
  }
}

async function writeAndSync(file: string, value: string): Promise<void> {
  const handle = await fs.open(file, "wx", 0o600);
  try {
    await handle.writeFile(value, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/**
 * Replaces one file with a fully synced same-directory generation. The existing
 * destination is never removed first: a failed replace therefore leaves the last
 * committed generation readable.
 */
export async function replaceTextAtomically(file: string, value: string): Promise<void> {
  if (typeof value !== "string" || value.includes("\0")) throw new Error("atomic-text-invalid");
  const directory = path.dirname(file);
  await fs.mkdir(directory, { recursive: true });
  const temporary = path.join(directory, `.${path.basename(file)}.${randomUUID()}.tmp`);
  try {
    await writeAndSync(temporary, value);
    await fs.rename(temporary, file);
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

/** Commits backup first and primary second, so at least one valid generation survives. */
export async function commitAtomicTextGeneration(
  primary: string,
  backup: string,
  next: string,
  previous?: string,
): Promise<void> {
  if (previous !== undefined) await replaceTextAtomically(backup, previous);
  await replaceTextAtomically(primary, next);
}

/**
 * Loads the primary generation, or restores a validator-approved backup. Invalid
 * bytes are never copied over a valid generation and are never silently deleted.
 */
export async function loadTextGeneration<T>(
  primary: string,
  backup: string,
  validate: (raw: string) => T,
): Promise<TextGeneration<T>> {
  let primaryError: unknown;
  try {
    const raw = await fs.readFile(primary, "utf8");
    return { value: validate(raw), source: "primary" };
  } catch (error) {
    primaryError = error;
  }
  try {
    const raw = await fs.readFile(backup, "utf8");
    const value = validate(raw);
    // A read-only directory must not turn a valid backup into an unavailable
    // settings state. Restoration is best-effort; the caller may retry later.
    await replaceTextAtomically(primary, raw).catch(() => undefined);
    return { value, source: "backup" };
  } catch (backupError) {
    throw new AggregateError([primaryError, backupError], "settings-generations-unavailable");
  }
}
