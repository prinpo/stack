/**
 * An AsyncDisposableStack only rejects after the last disposer settles. Observe
 * each failure while the stack unwinds so a later stall cannot hide it. Native
 * stacks still handle method lookup, reverse order and suppressed errors.
 */
export class WorkerResources extends AsyncDisposableStack {
  private pending?: unknown[];

  constructor(private readonly failed?: (error: unknown) => void) {
    super();
  }

  get pendingFailures(): readonly unknown[] {
    return this.pending ?? [];
  }

  override async disposeAsync() {
    if (this.disposed) return;
    this.pending = [];
    try {
      await super.disposeAsync();
    } finally {
      // Once settled, the native rejection carries the error chain.
      this.pending = undefined;
    }
  }

  private register<T>(add: (entry: AsyncDisposableStack) => T): T {
    if (this.disposed) throw new ReferenceError("Worker resources have already been disposed");
    const entry = new AsyncDisposableStack();
    const value = add(entry);
    super.defer(async () => {
      try {
        await entry.disposeAsync();
      } catch (error) {
        if (this.pending) {
          this.pending.push(error);
          this.failed?.(error);
        }
        throw error;
      }
    });
    return value;
  }

  override use<T extends AsyncDisposable | Disposable | null | undefined>(value: T) {
    return this.register((entry) => entry.use(value));
  }

  override adopt<T>(value: T, dispose: (value: T) => PromiseLike<void> | void) {
    return this.register((entry) => entry.adopt(value, dispose));
  }

  override defer(dispose: () => PromiseLike<void> | void) {
    this.register((entry) => entry.defer(dispose));
  }
}
