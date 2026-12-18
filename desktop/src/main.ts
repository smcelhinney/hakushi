// Hakushi desktop: a thin, locked-down window onto your own Hakushi server.
// First run asks for the server address and the owner key; the key is kept in the OS keychain (safeStorage).
import { app, BrowserWindow, dialog, ipcMain, Menu, safeStorage, session, shell, type MenuItemConstructorOptions, type Session } from "electron";
import { join } from "node:path";
import { normaliseServer } from "./server-url";
import { login, unreadCount } from "./server-client";
import { Store } from "./store";

const PARTITION = "persist:hakushi";
const isMac = process.platform === "darwin";
const BADGE_EVERY_MS = 60_000;

let store: Store;
let ses: Session;
let mainWin: BrowserWindow | null = null;
let onboardWin: BrowserWindow | null = null;
let origin: string | null = null;
let onboardNotice: string | null = null;
let badgeTimer: NodeJS.Timeout | null = null;
let lastRelogin = 0;

// A second launch focuses the running app instead.
if (!app.requestSingleInstanceLock()) app.quit();
app.on("second-instance", () => {
  const w = mainWin ?? onboardWin;
  if (w) {
    if (w.isMinimized()) w.restore();
    w.focus();
  }
});

// Tests point this at a throwaway folder.
if (process.env.HAKUSHI_USER_DATA) app.setPath("userData", process.env.HAKUSHI_USER_DATA);

app.whenReady().then(async () => {
  store = await Store.open(join(app.getPath("userData"), "settings.json"), {
    available: () => safeStorage.isAsyncEncryptionAvailable(),
    encrypt: (s) => safeStorage.encryptStringAsync(s),
    decrypt: (b) => safeStorage.decryptStringAsync(b),
  });
  ses = session.fromPartition(PARTITION);
  lockDownSession(ses);
  buildMenu();

  const server = store.server;
  const key = store.key();
  if (server && key && (await signIn(server, key)).ok) openMain(server);
  else {
    if (server && key) onboardNotice = "Couldn't sign in to your server. Check the address and key.";
    openOnboarding();
  }
});

app.on("window-all-closed", () => {
  if (!isMac) app.quit();
});
app.on("activate", () => {
  if (!mainWin && !onboardWin) {
    if (origin) openMain(origin);
    else openOnboarding();
  }
});

// Never let a page create a webview or open a window we didn't make.
app.on("web-contents-created", (_e, contents) => {
  contents.on("will-attach-webview", (e) => e.preventDefault());
  contents.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: "deny" };
  });
});

// ---------- signing in ----------

async function signIn(server: string, key: string) {
  const result = await login(server, key);
  if (!result.ok) return result;
  for (const c of result.cookies) {
    await ses.cookies.set({
      url: server,
      name: c.name,
      value: c.value,
      path: c.path,
      httpOnly: c.httpOnly,
      secure: c.secure,
      sameSite: c.sameSite,
      expirationDate: Math.floor(Date.now() / 1000) + (c.maxAge ?? 60 * 60 * 24 * 365),
    });
  }
  await ses.cookies.flushStore();
  return result;
}

async function signOut(notice: string | null = null) {
  store.signOut();
  await ses.clearStorageData({ storages: ["cookies"] });
  stopBadge();
  origin = null;
  onboardNotice = notice;
  openOnboarding();
  mainWin?.destroy();
  mainWin = null;
  buildMenu();
}

// ---------- the onboarding window ----------

function openOnboarding() {
  if (onboardWin) return onboardWin.focus();
  onboardWin = new BrowserWindow({
    width: 480,
    height: 640,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    title: "Connect to Hakushi",
    show: false,
    backgroundColor: "#F6F1E7",
    webPreferences: { preload: join(__dirname, "preload.js"), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  onboardWin.removeMenu();
  onboardWin.once("ready-to-show", () => onboardWin?.show());
  onboardWin.webContents.on("will-navigate", (e) => e.preventDefault());
  onboardWin.on("closed", () => {
    onboardWin = null;
    if (!mainWin && !isMac) app.quit();
  });
  onboardWin.loadFile(join(__dirname, "onboarding.html"));
}

const fromOnboarding = (e: Electron.IpcMainInvokeEvent) => !!onboardWin && e.sender === onboardWin.webContents && e.senderFrame?.url.startsWith("file://") === true;

ipcMain.handle("onboarding:initial", (e) => {
  if (!fromOnboarding(e)) return null;
  const notice = onboardNotice;
  onboardNotice = null;
  return { server: store.server ?? "", notice, canCancel: !!mainWin, keychain: store.keychain };
});

ipcMain.handle("onboarding:connect", async (e, rawServer: unknown, rawKey: unknown) => {
  if (!fromOnboarding(e)) return { ok: false, error: "Not allowed." };
  const parsed = normaliseServer(String(rawServer ?? ""));
  if ("error" in parsed) return { ok: false, error: parsed.error, field: "server" };
  const key = String(rawKey ?? "").trim();
  if (!key) return { ok: false, error: "Enter your owner key.", field: "key" };
  const result = await signIn(parsed.origin, key);
  if (!result.ok) return { ok: false, error: result.error, field: result.wrongKey ? "key" : "server" };
  await store.setAccount(parsed.origin, key);
  if (mainWin && origin !== parsed.origin) {
    mainWin.destroy();
    mainWin = null;
  }
  openMain(parsed.origin);
  onboardWin?.close();
  return { ok: true };
});

ipcMain.handle("onboarding:cancel", (e) => {
  if (fromOnboarding(e) && mainWin) onboardWin?.close();
});

// ---------- the main window ----------

function openMain(server: string) {
  origin = server;
  buildMenu();
  startBadge();
  if (mainWin) {
    mainWin.loadURL(server);
    return mainWin.focus();
  }
  const b = store.bounds;
  mainWin = new BrowserWindow({
    width: b?.width ?? 1280,
    height: b?.height ?? 820,
    x: b?.x,
    y: b?.y,
    minWidth: 720,
    minHeight: 480,
    title: "Hakushi",
    show: false,
    backgroundColor: "#F6F1E7",
    // No preload: the server's pages run like any website, with no access to Electron or Node.
    webPreferences: { partition: PARTITION, contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, spellcheck: true },
  });
  if (b?.maximized) mainWin.maximize();
  const win = mainWin;
  win.once("ready-to-show", () => win.show());

  // Stay on the server: anything else opens in the browser.
  win.webContents.on("will-navigate", (e, url) => {
    if (!sameOrigin(url)) {
      e.preventDefault();
      openExternal(url);
    }
  });
  win.webContents.on("will-frame-navigate", (e) => {
    if (e.isMainFrame) return;
    const u = e.url;
    if (u.startsWith("about:") || u.startsWith("data:") || sameOrigin(u)) return;
    e.preventDefault();
    openExternal(u);
  });
  win.webContents.on("did-fail-load", (_e, code, desc, url, isMainFrame) => {
    if (isMainFrame && code !== -3 /* aborted */) showOffline(win, desc, url);
  });

  const saveBounds = () => {
    if (win.isDestroyed()) return;
    store.setBounds({ ...win.getNormalBounds(), maximized: win.isMaximized() });
  };
  win.on("close", saveBounds);
  win.on("closed", () => {
    if (mainWin === win) {
      mainWin = null;
      stopBadge();
    }
  });
  win.loadURL(server);
}

function showOffline(win: BrowserWindow, desc: string, url: string) {
  const esc = (s: string) => s.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]!);
  const html = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Hakushi</title><style>body{margin:0;height:100vh;display:grid;place-items:center;background:#F6F1E7;color:#1E1C1A;font:300 16px/1.6 system-ui,sans-serif;text-align:center}
@media (prefers-color-scheme:dark){body{background:#1E1C1A;color:#F6F1E7}}p{max-width:42ch;color:#6B655C}</style>
<div><h1 style="font-weight:500;font-size:22px">Can't reach your server</h1><p>${esc(url)}<br>${esc(desc)}</p><p>Use View → Reload to try again, or File → Change server.</p></div>`;
  win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
}

const sameOrigin = (url: string) => {
  try {
    return !!origin && new URL(url).origin === origin;
  } catch {
    return false;
  }
};

function openExternal(url: string) {
  try {
    const u = new URL(url);
    if (u.protocol === "https:" || u.protocol === "http:" || u.protocol === "mailto:") void shell.openExternal(u.toString());
  } catch {
    /* not a URL */
  }
}

// ---------- session hardening and re-login ----------

function lockDownSession(s: Session) {
  // Only what a mail client needs: notifications, clipboard writes and full screen.
  const allowed = new Set(["notifications", "clipboard-sanitized-write", "fullscreen"]);
  s.setPermissionRequestHandler((wc, permission, cb, details) => cb(allowed.has(permission) && sameOrigin(details.requestingUrl ?? wc.getURL())));
  s.setPermissionCheckHandler((_wc, permission, requestingOrigin) => allowed.has(permission) && sameOrigin(requestingOrigin));

  // The session ended (key rotated, cookie cleared): sign in again with the saved key, or go back to onboarding.
  s.webRequest.onCompleted({ urls: ["http://*/api/*", "https://*/api/*"] }, (d) => {
    if (d.statusCode !== 401 || !sameOrigin(d.url) || new URL(d.url).pathname === "/api/login") return;
    void relogin();
  });
}

async function relogin() {
  const now = Date.now();
  if (now - lastRelogin < 30_000) return; // already tried just now
  lastRelogin = now;
  const key = store.key();
  if (!origin || !key) return signOut("Your session ended. Sign in again.");
  const r = await signIn(origin, key);
  if (r.ok) mainWin?.webContents.reload();
  else if (r.wrongKey) await signOut("Your owner key has changed on the server. Enter the new one.");
  // Otherwise the server is unreachable; the page shows its own error and the next request retries.
}

// ---------- unread badge ----------

function startBadge() {
  stopBadge();
  const tick = async () => {
    const key = store.key();
    if (!origin || !key) return;
    const n = await unreadCount(origin, key);
    if (n !== null) app.setBadgeCount(n);
  };
  void tick();
  badgeTimer = setInterval(tick, BADGE_EVERY_MS);
}

function stopBadge() {
  if (badgeTimer) clearInterval(badgeTimer);
  badgeTimer = null;
  app.setBadgeCount(0);
}

// ---------- menu ----------

function buildMenu() {
  const signedIn = !!origin;
  const account: MenuItemConstructorOptions[] = [
    { label: "Change Server…", click: () => openOnboarding() },
    {
      label: "Sign Out",
      enabled: signedIn,
      click: async () => {
        const { response } = await dialog.showMessageBox({ type: "question", buttons: ["Sign Out", "Cancel"], defaultId: 0, cancelId: 1, message: "Sign out of Hakushi?", detail: "Your owner key will be removed from this computer." });
        if (response === 0) await signOut();
      },
    },
    { type: "separator" },
    { label: "Open in Browser", enabled: signedIn, click: () => origin && openExternal(origin) },
  ];
  const template: MenuItemConstructorOptions[] = [
    ...(isMac ? [{ role: "appMenu" as const, submenu: [{ role: "about" as const }, { type: "separator" as const }, ...account, { type: "separator" as const }, { role: "services" as const }, { type: "separator" as const }, { role: "hide" as const }, { role: "hideOthers" as const }, { role: "unhide" as const }, { type: "separator" as const }, { role: "quit" as const }] }] : []),
    { label: "File", submenu: isMac ? [{ role: "close" }] : [...account, { type: "separator" }, { role: "quit" }] },
    { role: "editMenu" },
    {
      label: "View",
      submenu: [
        { label: "Reload", accelerator: "CmdOrCtrl+R", click: () => origin && mainWin?.loadURL(mainWin.webContents.getURL().startsWith(origin) ? mainWin.webContents.getURL() : origin) },
        { role: "forceReload" },
        { role: "toggleDevTools" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    { role: "windowMenu" },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
