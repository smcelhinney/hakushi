import { Hono } from "hono";
import { serveStatic } from "@hono/node-server/serve-static";
import { existsSync } from "node:fs";
import type { DB } from "./db.js";
import type { Vault } from "./crypto.js";
import type { ImapTester } from "./imap/test-connection.js";
import { ownerAuth } from "./auth.js";
import { accountRoutes } from "./routes/accounts.js";
import { mailRoutes, HttpError } from "./routes/mail.js";
import { sessionRoutes } from "./routes/session.js";
import { composeRoutes } from "./routes/compose.js";
import { DraftService } from "./mail/drafts.js";
import { BlockList } from "./mail/blocklist.js";
import { blocklistRoutes } from "./routes/blocklist.js";
import { trustedRoutes } from "./routes/trusted.js";
import { eventRoutes } from "./routes/events.js";
import { aiRoutes } from "./routes/ai.js";
import { mcpRoutes, mcpSettingsRoutes } from "./routes/mcp.js";
import { McpSettings } from "./mcp/settings.js";
import { OAuthStore } from "./oauth/store.js";
import { oauthRoutes } from "./oauth/routes.js";
import { calendarRoutes, type CalTester } from "./routes/calendar.js";
import { todayRoutes } from "./routes/today.js";
import { TodayService } from "./today/service.js";
import { BackgroundService } from "./today/background.js";
import type { CalStore } from "./cal/store.js";
import type { CalendarManager } from "./cal/sync.js";
import type { AiSettings } from "./ai/settings.js";
import type { TriageService } from "./ai/triage.js";
import type { Asker } from "./ai/ask.js";
import { MailStore } from "./mail/store.js";
import type { SyncControl } from "./mail/sync-manager.js";

export type AppDeps = {
  db: DB;
  vault: Vault;
  ownerToken: string;
  testImap: ImapTester;
  sync: SyncControl;
  /** Folder with the built web UI (index.html + assets). Omitted in tests. */
  webRoot?: string;
  ai?: { settings: AiSettings; triage: TriageService; asker?: (apiKey: string) => Asker };
  cal?: { store: CalStore; manager: CalendarManager; test: CalTester };
  /** fetch used for daily background photos; null disables backgrounds (tests). */
  backgroundFetch?: typeof fetch | null;
  drafts?: DraftService;
  blocklist?: BlockList;
};

export function createApp(deps: AppDeps) {
  const app = new Hono();

  app.get("/health", (c) => c.json({ ok: true }));

  // Access log for the MCP + OAuth surface only (method, path, status, client). Never logs tokens, codes or query strings.
  app.use("*", async (c, next) => {
    const path = new URL(c.req.url).pathname;
    if (!/^\/(mcp|oauth\/|\.well-known\/)/.test(path)) return next();
    const t = Date.now();
    await next();
    const ua = (c.req.header("user-agent") ?? "-").slice(0, 60);
    const ip = c.req.header("cf-connecting-ip") ?? "-";
    let why = "";
    if (c.res.status === 400 && path === "/mcp") {
      // Client errors on /mcp: note the reason and the protocol headers (no auth data).
      const body = await c.res.clone().text().catch(() => "");
      why = ` why=${body.slice(0, 160)} proto=${c.req.header("mcp-protocol-version") ?? "-"} session=${c.req.header("mcp-session-id") ? "yes" : "no"}`;
    }
    console.log(`[http] ${c.req.method} ${path} → ${c.res.status} ${Date.now() - t}ms ip=${ip} ua="${ua}"${why}`);
  });

  const store = new MailStore(deps.db, deps.vault);
  const mcpSettings = new McpSettings(deps.db);
  const drafts = deps.drafts ?? new DraftService(deps.db, store, deps.sync, (m) => console.log(m));
  const blocklist = deps.blocklist ?? new BlockList(deps.db, deps.sync, (m) => console.log(m));
  const oauth = new OAuthStore(deps.db);
  // OAuth (discovery, registration, consent, tokens) for MCP clients like Claude.ai and ChatGPT.
  app.route("/", oauthRoutes({ store: oauth, ownerToken: deps.ownerToken }));
  // MCP has its own token check (not the UI cookie), so it sits outside /api.
  app.route("/", mcpRoutes({ db: deps.db, store, sync: deps.sync, settings: mcpSettings, ownerToken: deps.ownerToken, cal: deps.cal?.store, calendars: deps.cal?.manager, oauth, drafts }));

  const api = new Hono();
  api.route("/", sessionRoutes(deps.ownerToken)); // public: /api/login, /api/logout
  api.use("*", ownerAuth(deps.ownerToken));
  api.get("/me", (c) => c.json({ ok: true }));
  api.route("/accounts", accountRoutes(deps));
  api.route("/", mailRoutes({ db: deps.db, store, sync: deps.sync }));
  api.route("/", composeRoutes({ db: deps.db, vault: deps.vault, store, sync: deps.sync, drafts }));
  api.route("/", blocklistRoutes(blocklist));
  api.route("/", trustedRoutes({ db: deps.db, store, sync: deps.sync, blocklist }));
  api.route("/", eventRoutes(deps.sync));
  if (deps.ai) api.route("/", aiRoutes({ ...deps.ai, db: deps.db, store, sync: deps.sync }));
  api.route("/", mcpSettingsRoutes(mcpSettings, oauth));
  if (deps.cal) api.route("/cal", calendarRoutes({ db: deps.db, vault: deps.vault, sync: deps.sync, ...deps.cal }));
  api.route(
    "/",
    todayRoutes(
      new TodayService(deps.db, deps.cal?.store, deps.ai?.settings, (m) => console.log(m)),
      deps.backgroundFetch === null ? undefined : new BackgroundService(deps.db, deps.vault, deps.backgroundFetch ?? fetch, (m) => console.log(m)),
    ),
  );
  api.all("*", (c) => c.json({ error: "not found" }, 404));
  app.route("/api", api);

  if (deps.webRoot && existsSync(deps.webRoot)) {
    const root = deps.webRoot;
    app.use("/assets/*", serveStatic({ root }));
    app.use("/favicon.svg", serveStatic({ root }));
    // Single-page app: every other GET gets index.html.
    app.get("*", serveStatic({ root, rewriteRequestPath: () => "/index.html" }));
  }

  app.notFound((c) => c.json({ error: "not found" }, 404));
  app.onError((err, c) => {
    if (err instanceof HttpError) return c.json({ error: err.message }, err.status);
    console.error(err);
    return c.json({ error: "internal" }, 500);
  });

  return app;
}
