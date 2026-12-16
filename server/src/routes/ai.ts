import { Hono } from "hono";
import { z } from "zod";
import { AiSettings, SUMMARY_MODELS } from "../ai/settings.js";
import type { TriageService } from "../ai/triage.js";
import { JevClient, JevError } from "../ai/jev.js";
import { ClaudeSummariser, describeClaudeError } from "../ai/claude.js";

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

export function aiRoutes(deps: { settings: AiSettings; triage: TriageService }) {
  const { settings, triage } = deps;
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

  return app;
}
