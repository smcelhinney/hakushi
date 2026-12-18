import { Hono } from "hono";
import { z } from "zod";
import type { BlockList } from "../mail/blocklist.js";

const Kind = z.enum(["address", "domain"]);
const Action = z.enum(["junk", "trash", "archive"]);

/** Block senders across every account (see mail/blocklist.ts). */
export function blocklistRoutes(blocklist: BlockList) {
  const app = new Hono();

  app.get("/blocklist", (c) => c.json({ entries: blocklist.list() }));

  /** Validate a sender and count matching inbox mail on the servers (for the "also move N messages" option). */
  app.get("/blocklist/preview", async (c) => {
    const q = z.object({ sender: z.string().min(1).max(320), kind: Kind }).safeParse(c.req.query());
    if (!q.success) return c.json({ error: "sender and kind required" }, 400);
    const check = blocklist.check(q.data.sender, q.data.kind);
    if ("error" in check) return c.json({ error: check.error }, 400);
    const perAccount = await blocklist.preview({ pattern: check.pattern, kind: q.data.kind });
    // existing: inbox mail; existingJunk: mail in spam folders (moved too unless the destination is Junk).
    return c.json({ ...check, kind: q.data.kind, existing: perAccount.reduce((n, a) => n + a.inbox, 0), existingJunk: perAccount.reduce((n, a) => n + a.junk, 0), perAccount });
  });

  app.post("/blocklist", async (c) => {
    const body = z
      .object({ sender: z.string().min(1).max(320), kind: Kind.default("address"), action: Action.default("junk"), moveExisting: z.boolean().default(true) })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "invalid", issues: body.error.issues }, 400);
    const entry = blocklist.add(body.data.sender, body.data.kind, body.data.action, { enforceNow: !body.data.moveExisting });
    if ("error" in entry) return c.json({ error: entry.error }, 400);
    const moved = body.data.moveExisting ? await blocklist.applyExisting(entry) : 0;
    if (body.data.moveExisting) blocklist.enforceAll(); // anything the server search didn't cover
    return c.json({ entry, moved }, 201);
  });

  /** Block several senders (multi-select): each by exact address. */
  app.post("/blocklist/many", async (c) => {
    const body = z
      .object({ senders: z.array(z.string().min(1).max(320)).min(1).max(200), action: Action.default("junk"), moveExisting: z.boolean().default(true) })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "invalid", issues: body.error.issues }, 400);
    const blocked: string[] = [];
    const skipped: Array<{ sender: string; error: string }> = [];
    let moved = 0;
    for (const sender of [...new Set(body.data.senders)]) {
      const entry = blocklist.add(sender, "address", body.data.action, { enforceNow: !body.data.moveExisting });
      if ("error" in entry) {
        skipped.push({ sender, error: entry.error });
        continue;
      }
      blocked.push(entry.pattern);
      if (body.data.moveExisting) moved += await blocklist.applyExisting(entry);
    }
    if (body.data.moveExisting) blocklist.enforceAll();
    return c.json({ blocked, skipped, moved }, blocked.length ? 201 : 400);
  });

  app.delete("/blocklist/:id{[0-9]+}", (c) => (blocklist.remove(Number(c.req.param("id"))) ? c.json({ ok: true }) : c.json({ error: "not found" }, 404)));

  return app;
}
