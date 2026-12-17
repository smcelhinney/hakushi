import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { startBackups } from "./backup.js";
import { serve } from "@hono/node-server";
import { loadConfig } from "./config.js";
import { openDataDb } from "./db.js";
import { createVault } from "./crypto.js";
import { createApp } from "./app.js";
import { testImapConnection } from "./imap/test-connection.js";
import { MailStore } from "./mail/store.js";
import { DraftService } from "./mail/drafts.js";
import { BlockList } from "./mail/blocklist.js";
import { SyncManager } from "./mail/sync-manager.js";
import { AiSettings } from "./ai/settings.js";
import { TriageService } from "./ai/triage.js";
import { CalStore } from "./cal/store.js";
import { CalendarManager, listCalendars, describeDavError } from "./cal/sync.js";

const config = loadConfig();
const db = openDataDb(config.dataDir);
const vault = createVault(config.secretKey);
const mailStore = new MailStore(db, vault);
const sync = new SyncManager(mailStore, { log: (m) => console.log(m) });
const drafts = new DraftService(db, mailStore, sync, (m) => console.log(m));
const blocklist = new BlockList(db, sync, (m) => console.log(m));
blocklist.markAll(); // hide anything already cached from a blocked sender
setTimeout(() => blocklist.enforceAll(), 20_000).unref(); // …and move it once accounts are connected
const webRoot = process.env.WEB_ROOT ?? fileURLToPath(new URL("../../web/dist", import.meta.url));
const aiSettings = new AiSettings(db, vault);
const triage = new TriageService(db, aiSettings, (id) => sync.notify(id), (m) => console.log(m));
const calStore = new CalStore(db, vault);
const calendars = new CalendarManager(calStore, () => sync.notify(0), { log: (m) => console.log(m) });
const testCal = async (c: { serverUrl: string; username: string; password: string }) => {
  try {
    const { cals } = await listCalendars(c);
    return { ok: true as const, calendars: cals.map((x) => (typeof x.displayName === "string" ? x.displayName : x.url)) };
  } catch (err) {
    return { ok: false as const, error: describeDavError(err) };
  }
};
const app = createApp({
  db, vault, ownerToken: config.ownerToken, testImap: testImapConnection, sync, webRoot, drafts, blocklist,
  ai: { settings: aiSettings, triage },
  cal: { store: calStore, manager: calendars, test: testCal },
});
calendars.startAll();
// Drafts saved while the server was down (or failing) get mirrored once accounts reconnect.
setTimeout(() => drafts.resume(), 15_000).unref();
sync.startAll();
// New mail (or previews arriving) → triage soon.
let triageTimer: NodeJS.Timeout | undefined;
sync.subscribe(() => {
  clearTimeout(triageTimer);
  triageTimer = setTimeout(() => triage.kick(), 1_000);
});
triage.start();
const stopBackups = startBackups(db, join(config.dataDir, "backups"), { keep: 14, log: (m) => console.log(m) });

const server = serve({ fetch: app.fetch, port: config.port, hostname: "0.0.0.0" }, (info) => {
  console.log(`hakushi server listening on :${info.port} (data: ${config.dataDir})`);
});

const shutdown = async () => {
  server.close();
  triage.stop();
  drafts.stop();
  blocklist.stop();
  stopBackups();
  calendars.stopAll();
  await sync.stopAll();
  db.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
