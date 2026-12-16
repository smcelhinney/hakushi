import { Hono } from "hono";
import { z } from "zod";
import { endSession, startSession, tokenMatches } from "../auth.js";

/** Public routes: exchange the owner token for a session cookie. */
export function sessionRoutes(ownerToken: string) {
  const app = new Hono();
  app.post("/login", async (c) => {
    const body = z.object({ token: z.string().min(1) }).safeParse(await c.req.json().catch(() => null));
    if (!body.success || !tokenMatches(body.data.token.trim(), ownerToken)) {
      await new Promise((r) => setTimeout(r, 750)); // slow down guessing
      return c.json({ error: "wrong token" }, 401);
    }
    startSession(c, ownerToken);
    return c.json({ ok: true });
  });
  app.post("/logout", (c) => {
    endSession(c);
    return c.json({ ok: true });
  });
  return app;
}
