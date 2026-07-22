export const SETUP_COMPLETION_RETRY_DELAYS_MS = [0, 100, 250, 500, 1_000] as const;

export interface SetupCompletionRefreshResult<T> {
  complete: boolean;
  snapshot: T | null;
}

interface SetupCompletionRefreshOptions<T> {
  read: () => Promise<T>;
  isComplete: (snapshot: T) => boolean;
  delaysMs?: readonly number[];
  wait?: (milliseconds: number) => Promise<void>;
}

function defaultWait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => globalThis.setTimeout(resolve, milliseconds));
}

export async function readSetupCompletionWithRetry<T>({
  read,
  isComplete,
  delaysMs = SETUP_COMPLETION_RETRY_DELAYS_MS,
  wait = defaultWait,
}: SetupCompletionRefreshOptions<T>): Promise<SetupCompletionRefreshResult<T>> {
  let snapshot: T | null = null;

  for (const delayMs of delaysMs) {
    if (delayMs > 0) await wait(delayMs);
    try {
      snapshot = await read();
      if (isComplete(snapshot)) return { complete: true, snapshot };
    } catch {
      // A progress event can race with the settings write or a renderer IPC reconnect.
    }
  }

  return { complete: false, snapshot };
}
