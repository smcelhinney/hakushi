import { Hono } from "hono";
import { z } from "zod";
import { AiSettings, SUMMARY_MODELS } from "../ai/settings.js";
import type { TriageService } from "../ai/triage.js";
import { JevClient, JevError } from "../ai/jev.js";
import { ClaudeSummariser, describeClaudeError } from "../ai/claude.js";
import { stream } from "hono/streaming";
import { AskTurns, ClaudeAsker, type Asker, type EmailForAsk } from "../ai/ask.js";
import type { DB } from "../db.js";
import type { MailStore } from "../mail/store.js";
import type { SyncControl } from "../mail/sync-manager.js";
import { htmlToText, type AttachmentInfo } from "../mail/mime.js";

const Patch = z
  .object({
    enabled: z.boolean().optional(),
    summaryModel: z.enum(SUMMARY_MODELS).optional(),
    briefModel: z.enum(SUMMARY_MODELS).optional(),
    spamThreshold: z.number().min(0.5).max(0.99).optional(),
    excludedAccounts: z.array(z.number().int()).optional(),
    jevKey: z.string().max(500).optional(),
    claudeKey: z.string().max(500).optional(),
  })
  .strict();

export type AiRouteDeps = {
  settings: AiSettings;
  triage: TriageService;
  db: DB;
  store: MailStore;
  sync: SyncControl;
  /** Tests swap in a fake. */
  asker?: (apiKey: string) => Asker;
};

const AskBody = z.object({ turns: AskTurns }).strict();

export function aiRoutes(deps: AiRouteDeps) {
  const { settings, triage, db, store, sync } = deps;
  const makeAsker = deps.asker ?? ((k: string) => new ClaudeAsker(k));
  const app = new Hono();

  const view = () => ({ ...settings.config(), keys: settings.hasKeys(), stats: triage.stats() });

  app.get("/settings/ai", (c) => c.json(view()));

  app.put("/settings/ai", async (c) => {
    const body = Patch.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "invalid", issues: body.error.issues }, 400);
    settings.update(body.data);
    triage.kick();
    return c.json(view());
  });

  /** Check both keys with tiny requests. */
  app.post("/settings/ai/test", async (c) => {
    const keys = settings.keys();
    const cfg = settings.config();
    const out: Record<string, { ok: boolean; error?: string }> = {};
    if (keys.jev) {
      try {
        await new JevClient(keys.jev, { maxRetries: 0 }).decide("Hello, can we meet on Friday?", {
          test: { type: "noul", instructions: "Is this a question?" },
        });
        out.jev = { ok: true };
      } catch (err) {
        out.jev = { ok: false, error: err instanceof JevError ? err.message : (err as Error).message };
      }
    } else out.jev = { ok: false, error: "No key set" };
    if (keys.claude) {
      try {
        await new ClaudeSummariser(keys.claude, cfg.summaryModel).ping();
        out.claude = { ok: true };
      } catch (err) {
        out.claude = { ok: false, error: describeClaudeError(err) };
      }
    } else out.claude = { ok: false, error: "No key set" };
    return c.json(out);
  });

  /** Classify (and summarise) one message now. Works in any folder. */
  app.post("/messages/:id{[0-9]+}/triage", async (c) => {
    try {
      return c.json(await triage.triageMessage(Number(c.req.param("id"))));
    } catch (err) {
      return c.json({ error: (err as Error).message }, 422);
    }
  });

  /**
   * Ask AI: a question about one message, answered by Claude as a stream of JSON lines:
   * {"type":"text","text":"…"} as it writes, then {"type":"done",content,refused,truncated} or {"type":"error",error}.
   * Needs only an Anthropic key (not "Sort new mail with AI"); accounts excluded from AI are never sent.
   */
  app.post("/messages/:id{[0-9]+}/ask", async (c) => {
    const key = settings.keys().claude;
    if (!key) return c.json({ error: "No Anthropic API key set" }, 403);
    const body = AskBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "invalid", issues: body.error.issues }, 400);
    const id = Number(c.req.param("id"));
    const loc = store.messageLocation(id);
    if (!loc) return c.json({ error: "not found" }, 404);
    if (settings.config().excludedAccounts.includes(loc.account_id)) return c.json({ error: "This account is excluded from AI" }, 403);
    if (!loc.body_fetched) {
      const s = sync.get(loc.account_id);
      if (!s) return c.json({ error: "That account isn't syncing right now" }, 409);
      await s.fetchBody(id);
    }
    const m = db
      .prepare("SELECT from_name, from_addr, to_addrs, cc_addrs, subject, date, body_text, body_html, attachments_json FROM messages WHERE id = ?")
      .get(id) as {
      from_name: string | null; from_addr: string | null; to_addrs: string | null; cc_addrs: string | null; subject: string | null;
      date: string | null; body_text: string | null; body_html: string | null; attachments_json: string | null;
    };
    const email: EmailForAsk = {
      from: m.from_name ? `${m.from_name} <${m.from_addr ?? ""}>` : (m.from_addr ?? ""),
      to: m.to_addrs,
      cc: m.cc_addrs,
      subject: m.subject,
      date: m.date,
      attachments: (JSON.parse(m.attachments_json ?? "[]") as AttachmentInfo[]).filter((a) => !a.inline).map((a) => a.filename),
      body: (m.body_text?.trim() ? m.body_text : m.body_html ? htmlToText(m.body_html) : "") ?? "",
    };

    c.header("content-type", "application/x-ndjson; charset=utf-8");
    c.header("cache-control", "no-cache, no-transform");
    c.header("x-accel-buffering", "no");
    return stream(c, async (out) => {
      const ctrl = new AbortController();
      out.onAbort(() => ctrl.abort());
      const send = (o: unknown) => out.write(`${JSON.stringify(o)}\n`);
      try {
        const r = await makeAsker(key).ask(email, body.data.turns, (text) => void send({ type: "text", text }), ctrl.signal);
        await send({ type: "done", ...r });
      } catch (err) {
        if (!ctrl.signal.aborted) await send({ type: "error", error: describeClaudeError(err) });
      }
    });
  });

  return app;
}
