import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import type { SyncControl } from "../mail/sync-manager.js";

/** Server-Sent Events: tells the UI to refetch when mail changes. Bursts are coalesced. */
export function eventRoutes(sync: SyncControl, opts: { coalesceMs?: number; pingMs?: number } = {}) {
  const app = new Hono();
  app.get("/events", (c) =>
    streamSSE(c, async (stream) => {
      const pending = new Set<number>();
      let timer: NodeJS.Timeout | undefined;
      const flush = () => {
        timer = undefined;
        const ids = [...pending];
        pending.clear();
        void stream.writeSSE({ event: "changed", data: JSON.stringify({ accounts: ids }) });
      };
      const unsubscribe = sync.subscribe((id) => {
        pending.add(id);
        timer ??= setTimeout(flush, opts.coalesceMs ?? 300);
      });
      const ping = setInterval(() => void stream.writeSSE({ event: "ping", data: "" }), opts.pingMs ?? 25_000);
      await stream.writeSSE({ event: "hello", data: "{}" });
      await new Promise<void>((resolve) => stream.onAbort(resolve));
      clearInterval(ping);
      clearTimeout(timer);
      unsubscribe();
    }),
  );
  return app;
}
