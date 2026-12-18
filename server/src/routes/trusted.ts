import { Hono } from "hono";
import { z } from "zod";
import type { DB } from "../db.js";
import type { BlockList } from "../mail/blocklist.js";
import type { MailStore } from "../mail/store.js";
import type { SyncControl } from "../mail/sync-manager.js";
import { addTrusted, clearSpamFrom, listTrusted, removeTrusted } from "../mail/trusted.js";

/** Trusted senders and "Not spam". */
export function trustedRoutes(deps: { db: DB; store: MailStore; sync: SyncControl; blocklist: BlockList }) {
  const { db, store, sync, blocklist } = deps;
  const app = new Hono();

  app.get("/trusted", (c) => c.json({ entries: listTrusted(db) }));

  app.post("/trusted", async (c) => {
    const body = z.object({ sender: z.string().min(1).max(320) }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "sender required" }, 400);
    const t = addTrusted(db, body.data.sender);
    if ("error" in t) return c.json(t, 400);
    clearSpamFrom(db, t.pattern);
    for (const s of sync.status()) sync.notify(s.accountId);
    return c.json({ entry: t }, 201);
  });

  app.delete("/trusted/:id{[0-9]+}", (c) => (removeTrusted(db, Number(c.req.param("id"))) ? c.json({ ok: true }) : c.json({ error: "not found" }, 404)));

  /**
   * "Not spam": clear the spam mark on this message (and, when trusting, on all cached mail from the sender), trust the
   * sender so triage never marks them spam again, lift an address block on them, and move the message to the inbox if
   * it's sitting in the account's spam folder.
   */
  app.post("/messages/:id{[0-9]+}/not-spam", async (c) => {
    const id = Number(c.req.param("id"));
    const body = z.object({ trust: z.boolean().default(true) }).safeParse((await c.req.json().catch(() => ({}))) ?? {});
    const trust = body.success ? body.data.trust : true;
    const loc = store.messageLocation(id);
    if (!loc) return c.json({ error: "not found" }, 404);
    const from = (db.prepare("SELECT from_addr FROM messages WHERE id = ?").get(id) as { from_addr: string | null }).from_addr;
    db.prepare("UPDATE triage SET is_spam = 0 WHERE message_id = ?").run(id);
    let trusted: string | null = null;
    let cleared = 1;
    let unblocked: string | null = null;
    let stillBlockedBy: string | null = null;
    if (trust && from) {
      const t = addTrusted(db, from);
      if (!("error" in t)) {
        trusted = t.pattern;
        cleared = 1 + clearSpamFrom(db, t.pattern); // this message (already cleared) plus the rest of their mail
        const block = blocklist.match(from);
        if (block?.kind === "address") {
          blocklist.remove(block.id);
          unblocked = block.pattern;
        } else if (block) stillBlockedBy = block.pattern;
      }
    }
    // In the provider's spam folder? Put it back in the inbox.
    let movedToInbox = false;
    const folder = store.folderById(loc.folder_id);
    if (folder?.special_use === "\\Junk") {
      const inbox = store.folderBySpecialUse(loc.account_id, "\\Inbox");
      const s = sync.get(loc.account_id);
      if (inbox && s) {
        try {
          await s.move(id, inbox.id);
          movedToInbox = true;
        } catch (err) {
          console.log(`[account ${loc.account_id}] not-spam: moving message ${id} to the inbox failed: ${(err as Error).message}`);
        }
      }
    }
    sync.notify(loc.account_id);
    return c.json({ ok: true, trusted, cleared, movedToInbox, unblocked, stillBlockedBy });
  });

  return app;
}
