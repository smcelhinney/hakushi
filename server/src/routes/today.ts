import { Hono } from "hono";
import { z } from "zod";
import type { TodayService } from "../today/service.js";
import type { BackgroundService } from "../today/background.js";

const Q = z.object({
  start: z.string().datetime({ offset: true }),
  days: z.coerce.number().int().min(1).max(7).default(4),
  tz: z.string().max(64).default("UTC"),
});

export const validTz = (tz: string) => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return tz;
  } catch {
    return "UTC";
  }
};

export function todayRoutes(today: TodayService, bg?: BackgroundService) {
  const app = new Hono();
  if (bg) {
    app.get("/today/background", async (c) => {
      const date = c.req.query("date") ?? "";
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return c.json({ error: "date=YYYY-MM-DD required" }, 400);
      return c.json({ background: await bg.forDate(date) });
    });
    /** Swap today's photo for another (themed with an Unsplash key, random otherwise). */
    app.post("/today/background/next", async (c) => {
      const body = (await c.req.json().catch(() => null)) as { date?: unknown } | null;
      const date = typeof body?.date === "string" ? body.date : "";
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return c.json({ error: "date (YYYY-MM-DD) required" }, 400);
      const background = await bg.next(date);
      return background ? c.json({ background }) : c.json({ error: "Couldn't fetch another photo right now." }, 502);
    });
    app.get("/settings/background", (c) => c.json(bg.config()));
    app.put("/settings/background", async (c) => {
      const body = z
        .object({ enabled: z.boolean().optional(), query: z.string().max(80).optional(), unsplashKey: z.string().max(200).optional() })
        .strict()
        .safeParse(await c.req.json().catch(() => null));
      if (!body.success) return c.json({ error: "invalid", issues: body.error.issues }, 400);
      bg.update(body.data);
      return c.json(bg.config());
    });
  }
  app.get("/today", (c) => {
    const q = Q.safeParse(c.req.query());
    if (!q.success) return c.json({ error: "invalid", issues: q.error.issues }, 400);
    const g = today.gather(new Date(q.data.start), q.data.days);
    const brief = today.cached();
    const fp = today.fingerprint(q.data.days === 4 ? g : today.gather(new Date(q.data.start), 4));
    return c.json({
      ...g,
      brief,
      briefAvailable: today.briefAvailable(),
      briefStale: today.briefAvailable() && brief?.fingerprint !== fp,
      briefError: today.lastError,
    });
  });
  app.post("/today/brief", async (c) => {
    const body = Q.extend({ force: z.boolean().default(false) }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "invalid", issues: body.error.issues }, 400);
    const brief = await today.brief(new Date(body.data.start), validTz(body.data.tz), { force: body.data.force });
    return c.json({ brief, briefError: today.lastError });
  });
  return app;
}
