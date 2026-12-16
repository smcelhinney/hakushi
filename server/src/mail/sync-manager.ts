import { EventEmitter } from "node:events";
import { AccountSync, type AccountSyncOptions } from "./account-sync.js";
import type { MailStore } from "./store.js";

/** What the HTTP layer needs from sync. Lets route tests run without IMAP. */
export interface SyncControl {
  add(accountId: number): void;
  remove(accountId: number): Promise<void>;
  get(accountId: number): AccountSync | undefined;
  status(): Array<{ accountId: number; state: string; lastError: string | null; lastSyncAt: string | null }>;
  /** Called with an account id whenever its cached mail or sync state changes. Returns an unsubscribe function. */
  subscribe(fn: (accountId: number) => void): () => void;
  /** Announce a change made outside sync (e.g. AI triage) to subscribers. */
  notify(accountId: number): void;
}

export class SyncManager implements SyncControl {
  private syncs = new Map<number, AccountSync>();
  private bus = new EventEmitter().setMaxListeners(100);

  constructor(
    private store: MailStore,
    private opts: AccountSyncOptions = {},
  ) {}

  startAll() {
    for (const id of this.store.accountIds()) this.add(id);
  }

  add(accountId: number) {
    if (this.syncs.has(accountId)) return;
    const s = new AccountSync(accountId, this.store, this.opts);
    s.on("changed", (id: number) => this.bus.emit("changed", id));
    this.syncs.set(accountId, s);
    s.start();
  }

  async remove(accountId: number) {
    const s = this.syncs.get(accountId);
    this.syncs.delete(accountId);
    await s?.stop();
    this.bus.emit("changed", accountId);
  }

  notify(accountId: number) {
    this.bus.emit("changed", accountId);
  }

  subscribe(fn: (accountId: number) => void) {
    this.bus.on("changed", fn);
    return () => void this.bus.off("changed", fn);
  }

  get(accountId: number) {
    return this.syncs.get(accountId);
  }

  status() {
    return [...this.syncs.values()].map((s) => ({
      accountId: s.accountId,
      state: s.state,
      lastError: s.lastError,
      lastSyncAt: s.lastSyncAt?.toISOString() ?? null,
    }));
  }

  async stopAll() {
    await Promise.allSettled([...this.syncs.values()].map((s) => s.stop()));
    this.syncs.clear();
  }
}
