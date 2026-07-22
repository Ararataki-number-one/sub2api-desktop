import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import {
  SetupJournalCorruptError,
  type SetupJournal,
  type SetupJournalStore,
  type SetupJournalTarget,
} from "./setup-journal.js";

export interface SetupJournalRecoveryResult {
  journal: SetupJournal | null;
  recovered: boolean;
  readOnlyInventorySucceeded: boolean | null;
  recoveryCode: "setup-journal-corrupt" | null;
}

export interface SetupJournalRecoveryOptions {
  store: SetupJournalStore;
  target: SetupJournalTarget;
  inspectReadOnly: (target: SetupJournalTarget) => Promise<unknown>;
  now?: () => Date;
  idFactory?: () => string;
}

function quarantineFileName(now: Date, id: string): string {
  const stamp = now.toISOString().replace(/[-:.]/g, "");
  const safeId = /^[0-9a-f-]{8,64}$/i.test(id) ? id.replace(/-/g, "") : randomUUID().replace(/-/g, "");
  return `setup-v1.corrupt.${stamp}.${safeId.slice(0, 16)}.bin`;
}

/**
 * Recovers only a structurally invalid journal. The original bytes are moved to a private
 * quarantine directory and are never returned to the caller or support-report pipeline.
 */
export async function loadSetupJournalWithRecovery(
  options: SetupJournalRecoveryOptions,
): Promise<SetupJournalRecoveryResult> {
  return options.store.withLock(async (session) => {
    try {
      return {
        journal: await session.load(),
        recovered: false,
        readOnlyInventorySucceeded: null,
        recoveryCode: null,
      };
    } catch (error) {
      if (!(error instanceof SetupJournalCorruptError)) throw error;
    }

    const quarantineDirectory = path.join(options.store.directory, "quarantine");
    await fs.mkdir(quarantineDirectory, { recursive: true, mode: 0o700 });
    const quarantinePath = path.join(
      quarantineDirectory,
      quarantineFileName((options.now ?? (() => new Date()))(), (options.idFactory ?? randomUUID)()),
    );
    await fs.rename(options.store.journalPath, quarantinePath);
    const quarantinedStat = await fs.lstat(quarantinePath);
    if (quarantinedStat.isFile()) await fs.chmod(quarantinePath, 0o600).catch(() => undefined);

    let readOnlyInventorySucceeded = true;
    try {
      await options.inspectReadOnly(options.target);
    } catch {
      readOnlyInventorySucceeded = false;
    }

    const journal = await session.create(options.target);
    return {
      journal,
      recovered: true,
      readOnlyInventorySucceeded,
      recoveryCode: "setup-journal-corrupt",
    };
  });
}
