export interface SequencedFailure<T> {
  readonly sequence: number;
  readonly observedAt: number;
  readonly value: Readonly<T>;
}

export interface LatestFailureCoordinatorOptions<T, R> {
  diagnose(ticket: SequencedFailure<T>): Promise<R>;
  commit(ticket: SequencedFailure<T>, result: R): void | Promise<void>;
  onError?(ticket: SequencedFailure<T>, error: unknown): void | Promise<void>;
}

/**
 * Coalesces bursts of failures and permits only the newest still-current result
 * to update UI or persistent diagnostics. A later successful request also
 * invalidates all in-flight failure work.
 */
export class LatestFailureCoordinator<T, R> {
  private sequence = 0;
  private latest: SequencedFailure<T> | null = null;
  private pending: SequencedFailure<T> | null = null;
  private drainTask: Promise<void> | null = null;

  constructor(private readonly options: LatestFailureCoordinatorOptions<T, R>) {}

  observeFailure(value: Readonly<T>, observedAt: number): SequencedFailure<T> {
    if (!Number.isFinite(observedAt) || observedAt <= 0) throw new RangeError("failure-observed-at-invalid");
    const ticket = Object.freeze({ sequence: ++this.sequence, observedAt, value });
    this.latest = ticket;
    this.pending = ticket;
    this.startDrain();
    return ticket;
  }

  observeSuccess(): void {
    this.sequence += 1;
    this.latest = null;
    this.pending = null;
  }

  current(now: number, freshnessMs: number): SequencedFailure<T> | null {
    const ticket = this.latest;
    if (
      !ticket
      || !Number.isFinite(now)
      || !Number.isFinite(freshnessMs)
      || freshnessMs <= 0
      || now < ticket.observedAt
      || now - ticket.observedAt > freshnessMs
    ) return null;
    return ticket;
  }

  isCurrent(ticket: SequencedFailure<T>): boolean {
    return this.latest?.sequence === ticket.sequence && this.sequence === ticket.sequence;
  }

  generation(): number {
    return this.sequence;
  }

  async waitForIdle(): Promise<void> {
    while (this.drainTask) await this.drainTask;
  }

  private startDrain(): void {
    if (this.drainTask) return;
    const task = this.drain();
    this.drainTask = task;
    void task.finally(() => {
      if (this.drainTask === task) this.drainTask = null;
      if (this.pending) this.startDrain();
    });
  }

  private async drain(): Promise<void> {
    while (this.pending) {
      const ticket = this.pending;
      this.pending = null;
      try {
        const result = await this.options.diagnose(ticket);
        if (this.isCurrent(ticket)) await this.options.commit(ticket, result);
      } catch (error) {
        if (this.isCurrent(ticket)) {
          try {
            await this.options.onError?.(ticket, error);
          } catch {
            // Diagnostics are observational and must never escape into API flow.
          }
        }
      }
    }
  }
}
