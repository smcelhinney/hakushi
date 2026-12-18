import { Hono } from "hono";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { DB } from "../db.js";
import type { Vault } from "../crypto.js";
import type { ImapCredentials, ImapTester } from "../imap/test-connection.js";
import { IMAP_PRESETS, PRESET_NAMES, SMTP_PRESETS } from "../imap/presets.js";
import type { SyncControl } from "../mail/sync-manager.js";

const Creds = z
  .object({
    preset: z.enum(PRESET_NAMES).optional(),
    imapHost: z.string().min(1).optional(),
    imapPort: z.number().int().positive().optional(),
    imapSecure: z.boolean().optional(),
    email: z.string().email(),
    username: z.string().min(1).optional(), // defaults to email
    password: z.string().min(1),
  })
  .refine((v) => v.preset || v.imapHost, { message: "Give a preset or an imapHost" });

const NewAccount = Creds.and(
  z.object({
    name: z.string().min(1).optional(),
    colour: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
    fromName: z.string().max(100).optional(),
    smtpHost: z.string().min(1).optional(),
    smtpPort: z.number().int().positive().optional(),
    smtpSecure: z.boolean().optional(),
  }),
);

const UpdateAccount = z
  .object({
    name: z.string().min(1).optional(),
    colour: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional(),
    fromName: z.string().max(100).nullable().optional(),
    smtpHost: z.string().min(1).optional(),
    smtpPort: z.number().int().positive().optional(),
    smtpSecure: z.boolean().optional(),
  })
  .strict();

function resolveCreds(input: z.infer<typeof Creds>): ImapCredentials {
  const preset = input.preset ? IMAP_PRESETS[input.preset] : undefined;
  return {
    host: input.imapHost ?? preset!.host,
    port: input.imapPort ?? preset?.port ?? 993,
    secure: input.imapSecure ?? preset?.secure ?? true,
    username: input.username ?? input.email,
    password: input.password,
  };
}

type AccountRow = {
  id: number;
  name: string;
  email: string;
  imap_host: string;
  imap_port: number;
  imap_secure: number;
  username: string;
  colour: string | null;
  created_at: string;
  last_sync_at: string | null;
  last_error: string | null;
  smtp_host: string | null;
  smtp_port: number | null;
  smtp_secure: number;
  from_name: string | null;
};

// Never select password_enc here.
const PUBLIC_COLS =
  "id, name, email, imap_host, imap_port, imap_secure, username, colour, created_at, last_sync_at, last_error, smtp_host, smtp_port, smtp_secure, from_name";

const toJson = (r: AccountRow) => ({
  id: r.id,
  name: r.name,
  email: r.email,
  imapHost: r.imap_host,
  imapPort: r.imap_port,
  imapSecure: r.imap_secure === 1,
  username: r.username,
  colour: r.colour,
  createdAt: r.created_at,
  lastSyncAt: r.last_sync_at,
  lastError: r.last_error,
  smtpHost: r.smtp_host,
  smtpPort: r.smtp_port,
  smtpSecure: r.smtp_secure === 1,
  fromName: r.from_name,
});

// Gravatar lookups, cached for a day (including "no Gravatar"), so the browser never talks to Gravatar.
const avatarCache = new Map<string, { at: number; body: ArrayBuffer | null; type: string }>();
const AVATAR_TTL = 24 * 3600_000;

export function accountRoutes(deps: { db: DB; vault: Vault; testImap: ImapTester; sync: SyncControl; fetchImpl?: typeof fetch }) {
  const { db, vault, testImap, sync } = deps;
  const app = new Hono();

  /** The account's Gravatar (by SHA-256 of the address), or 404 so the UI shows initials. */
  app.get("/:id{[0-9]+}/avatar", async (c) => {
    const row = db.prepare("SELECT email FROM accounts WHERE id = ?").get(Number(c.req.param("id"))) as { email: string } | undefined;
    if (!row) return c.json({ error: "not found" }, 404);
    const hash = createHash("sha256").update(row.email.trim().toLowerCase()).digest("hex");
    let hit = avatarCache.get(hash);
    if (!hit || Date.now() - hit.at > AVATAR_TTL) {
      try {
        const res = await (deps.fetchImpl ?? fetch)(`https://gravatar.com/avatar/${hash}?s=96&d=404`, { signal: AbortSignal.timeout(5_000) });
        hit = { at: Date.now(), body: res.ok ? await res.arrayBuffer() : null, type: res.headers.get("content-type") ?? "image/png" };
      } catch {
        hit = { at: Date.now() - AVATAR_TTL + 10 * 60_000, body: null, type: "" }; // network trouble: retry in 10 minutes
      }
      avatarCache.set(hash, hit);
    }
    if (!hit.body) return c.body(null, 404, { "Cache-Control": "private, max-age=3600" });
    return c.body(hit.body, 200, { "Content-Type": hit.type, "Cache-Control": "private, max-age=86400" });
  });

  app.get("/", (c) => {
    const rows = db.prepare(`SELECT ${PUBLIC_COLS} FROM accounts ORDER BY id`).all() as AccountRow[];
    return c.json(rows.map(toJson));
  });

  app.get("/:id{[0-9]+}", (c) => {
    const row = db.prepare(`SELECT ${PUBLIC_COLS} FROM accounts WHERE id = ?`).get(Number(c.req.param("id"))) as
      | AccountRow
      | undefined;
    return row ? c.json(toJson(row)) : c.json({ error: "not found" }, 404);
  });

  // Try the credentials without saving anything.
  app.post("/test", async (c) => {
    const body = Creds.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "invalid", issues: body.error.issues }, 400);
    return c.json(await testImap(resolveCreds(body.data)));
  });

  // Test, then save. Refuses to save credentials that don't work.
  app.post("/", async (c) => {
    const body = NewAccount.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "invalid", issues: body.error.issues }, 400);
    const creds = resolveCreds(body.data);
    const test = await testImap(creds);
    if (!test.ok) return c.json({ error: "connection_failed", detail: test.error }, 422);

    const smtp = body.data.preset ? SMTP_PRESETS[body.data.preset] : undefined;
    const info = db
      .prepare(
        `INSERT INTO accounts (name, email, imap_host, imap_port, imap_secure, username, password_enc, colour, smtp_host, smtp_port, smtp_secure, from_name)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        body.data.name ?? body.data.email,
        body.data.email,
        creds.host,
        creds.port,
        creds.secure ? 1 : 0,
        creds.username,
        vault.encrypt(creds.password),
        body.data.colour ?? null,
        body.data.smtpHost ?? smtp?.host ?? null,
        body.data.smtpPort ?? smtp?.port ?? 465,
        (body.data.smtpSecure ?? smtp?.secure ?? true) ? 1 : 0,
        body.data.fromName ?? null,
      );
    const row = db.prepare(`SELECT ${PUBLIC_COLS} FROM accounts WHERE id = ?`).get(info.lastInsertRowid) as AccountRow;
    sync.add(row.id);
    return c.json({ ...toJson(row), folders: test.folders }, 201);
  });

  app.patch("/:id{[0-9]+}", async (c) => {
    const id = Number(c.req.param("id"));
    const body = UpdateAccount.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "invalid", issues: body.error.issues }, 400);
    const d = body.data;
    const res = db
      .prepare(
        `UPDATE accounts SET name = COALESCE(?, name), colour = CASE WHEN ? THEN ? ELSE colour END,
           from_name = CASE WHEN ? THEN ? ELSE from_name END,
           smtp_host = COALESCE(?, smtp_host), smtp_port = COALESCE(?, smtp_port), smtp_secure = COALESCE(?, smtp_secure) WHERE id = ?`,
      )
      .run(
        d.name ?? null, d.colour !== undefined ? 1 : 0, d.colour ?? null,
        d.fromName !== undefined ? 1 : 0, d.fromName ?? null,
        d.smtpHost ?? null, d.smtpPort ?? null, d.smtpSecure === undefined ? null : d.smtpSecure ? 1 : 0, id,
      );
    if (res.changes === 0) return c.json({ error: "not found" }, 404);
    const row = db.prepare(`SELECT ${PUBLIC_COLS} FROM accounts WHERE id = ?`).get(id) as AccountRow;
    return c.json(toJson(row));
  });

  app.delete("/:id{[0-9]+}", async (c) => {
    const id = Number(c.req.param("id"));
    await sync.remove(id);
    const res = db.prepare("DELETE FROM accounts WHERE id = ?").run(id);
    return res.changes ? c.body(null, 204) : c.json({ error: "not found" }, 404);
  });

  return app;
}
