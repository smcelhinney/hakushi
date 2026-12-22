export type Triage = {
  category: string | null;
  isSpam: boolean | null;
  spamProb: number | null;
  needsReply: boolean | null;
  summary: string | null;
  mentionedDate?: string | null;
};

export const TABS = ["all", "people", "reply", "updates", "newsletters", "spam"] as const;
export type Tab = (typeof TABS)[number];
export type TabCounts = Record<Tab, number>;

export type AiSettings = {
  enabled: boolean;
  summaryModel: string;
  briefModel: string;
  spamThreshold: number;
  excludedAccounts: number[];
  keys: { jev: boolean; claude: boolean };
  stats: { triaged: number; pending: number; lastError: string | null };
};
export type AiPatch = Partial<Pick<AiSettings, "enabled" | "summaryModel" | "briefModel" | "spamThreshold" | "excludedAccounts">> & { jevKey?: string; claudeKey?: string };

export type MessageItem = {
  id: number;
  accountId: number;
  accountName: string;
  accountColour: string | null;
  folderId: number;
  threadId: string | null;
  from: { name: string | null; address: string | null };
  to: string | null;
  subject: string | null;
  date: string | null;
  snippet: string | null;
  seen: boolean;
  flagged: boolean;
  hasAttachments: boolean;
  isList: boolean;
  triage: Triage | null;
  /** Drafts view only: whether the copy in the account's Drafts folder is up to date. */
  draftStatus?: "pending" | "synced" | "error";
  draftError?: string | null;
};

export type MessageDetail = MessageItem & {
  messageId: string | null;
  cc: string | null;
  /** Only on mail you sent. */
  bcc: string | null;
  bodyText: string | null;
  bodyHtml: string | null;
  senderSite: string | null;
  imagesAllowed: boolean;
  unsubscribe: { https: string | null; mailto: { to: string; subject: string; body: string } | null; oneClick: boolean } | null;
  unsubscribed: Unsubscribed | null;
  attachments: Attachment[];
};
export type TrustedSender = { id: number; pattern: string; createdAt: string };
export type NotSpamResult = { ok: true; trusted: string | null; cleared: number; movedToInbox: boolean; unblocked: string | null; stillBlockedBy: string | null };
export type BlockKind = "address" | "domain";
export type BlockAction = "junk" | "trash" | "archive";
export type BlockEntry = { id: number; pattern: string; kind: BlockKind; action: BlockAction; hits: number; lastHitAt: string | null; createdAt: string };
export type BlockPreview = { pattern: string; kind: BlockKind; sharedProvider: boolean; existing: number; existingJunk: number; perAccount: Array<{ accountId: number; inbox: number; junk: number }> };
export type Attachment = { part: string; filename: string; mime: string; size: number };
/** Download URL for an attachment; `preview` shows images and PDFs in the browser instead. */
export const attachmentUrl = (messageId: number, part: string, preview = false) =>
  `/api/messages/${messageId}/attachments/${part}${preview ? "?inline=1" : ""}`;
export type Unsubscribed = { method: "one-click" | "web" | "email"; status: "done" | "requested"; at: string };
export type Page = { items: MessageItem[]; next: string | null; unread?: number };

export type SyncStatus = { accountId: number; state: string; lastError: string | null; lastSyncAt: string | null };
export type Folder = { id: number; path: string; name: string; specialUse: string | null; total: number | null; unread: number | null };
export type AccountTree = { id: number; name: string; email: string; colour: string | null; sync: SyncStatus | null; drafts?: number; folders: Folder[] };

export type Account = {
  id: number;
  name: string;
  email: string;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  username: string;
  colour: string | null;
  lastSyncAt: string | null;
  lastError: string | null;
  smtpHost: string | null;
  smtpPort: number | null;
  smtpSecure: boolean;
  fromName: string | null;
};

export type ReplyMode = "reply" | "replyAll" | "forward";
export type Draft = {
  accountId: number;
  to: string[];
  cc: string[];
  bcc?: string[];
  subject: string;
  text: string;
  replyTo?: { messageId: number; mode: ReplyMode };
  draftId?: number; // a saved draft (in the account's Drafts folder)
  inReplyTo?: string | null; // threading carried by a reopened draft
  references?: string[];
};
export type SendResult = { ok: true; messageId: string; accepted: string[]; rejected: string[]; savedToSent: boolean };

export type NewAccount = {
  preset?: "gmail" | "icloud" | "fastmail" | "yahoo" | "aol" | "spacemail";
  imapHost?: string;
  imapPort?: number;
  imapSecure?: boolean;
  email: string;
  username?: string;
  password: string;
  name?: string;
};

export type McpSettings = {
  hasToken: boolean;
  allowWrites: boolean;
  log: Array<{ at: string; client: string | null; tool: string; args: string; ok: number }>;
  clients: Array<{ clientId: string; name: string | null; createdAt: string; lastUsedAt: string | null; redirectHost: string | null; connected: boolean }>;
  token?: string;
};

export type Invitee = { name: string | null; email: string; status: "accepted" | "declined" | "tentative" | "needs-action"; byServer: boolean; invitedAt?: string | null };
export type CalEvent = {
  id: string;
  objectId: number;
  recurring: boolean;
  recurrenceId: string | null;
  uid: string;
  calendarId: number;
  calendar: string;
  colour: string | null;
  title: string;
  start: string; // ISO (timed) or YYYY-MM-DD (all-day)
  end: string;
  allDay: boolean;
  location: string | null;
  description: string | null;
  organizer: { name: string | null; email: string } | null;
  attendees: Invitee[];
};
export type Calendar = { id: number; name: string; colour: string | null; visible: boolean; accountId: number; accountName: string; events: number; writable: boolean };
export type EventInput = { title?: string; start?: string; end?: string; allDay?: boolean; location?: string | null; description?: string | null; attendees?: string[]; inviteFrom?: number };
export type CalAccount = {
  id: number;
  name: string;
  serverUrl: string;
  username: string;
  lastSyncAt: string | null;
  lastError: string | null;
  sync: { state: string; lastError: string | null } | null;
};

export type TodayMail = {
  id: number;
  accountId: number;
  accountName: string;
  accountColour: string | null;
  from: { name: string | null; address: string | null };
  subject: string | null;
  date: string | null;
  snippet: string | null;
  summary: string | null;
  mentionedDate: string | null;
};
export type MailGroup = "needs_reply" | "people" | "bookings" | "updates" | "newsletters" | "spam" | "other";
export type Brief = {
  headline: string;
  items?: Array<{ icon: string; text: string }>;
  points?: string[]; // briefs written before icons
  generatedAt: string;
  model: string;
  fingerprint: string;
};
export type Today = {
  start: string;
  end: string;
  events: CalEvent[];
  mail: Record<MailGroup, TodayMail[]>;
  mentioned: TodayMail[];
  brief: Brief | null;
  briefAvailable: boolean;
  briefStale: boolean;
  briefError: string | null;
};

export type Background = { date: string; provider: "unsplash" | "picsum"; url: string; color: string | null; author: string; authorUrl: string | null; photoUrl: string };
export type BackgroundSettings = { enabled: boolean; query: string; hasUnsplashKey: boolean };

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

let onUnauthorized: () => void = () => {};
export const setUnauthorizedHandler = (fn: () => void) => (onUnauthorized = fn);

async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method,
    credentials: "same-origin",
    headers: { "x-ui": "1", ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (res.status === 401 && path !== "/login") onUnauthorized();
  if (!res.ok) throw new ApiError(res.status, data?.detail ?? data?.error ?? res.statusText);
  return data as T;
}

/** Ask AI: the conversation as the server takes it. Claude's answers go back as the content blocks it returned. */
export type AskTurn = { role: "user"; content: string } | { role: "assistant"; content: unknown[] };
export type AskEvent =
  | { type: "text"; text: string }
  | { type: "done"; content: unknown[]; refused: boolean; truncated: boolean }
  | { type: "error"; error: string };

/** Streams Claude's answer about one message: `onEvent` gets each JSON line as it arrives. */
export async function askAboutMessage(id: number, turns: AskTurn[], onEvent: (e: AskEvent) => void, signal: AbortSignal): Promise<void> {
  const res = await fetch(`/api/messages/${id}/ask`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "x-ui": "1", "content-type": "application/json" },
    body: JSON.stringify({ turns }),
    signal,
  });
  if (res.status === 401) onUnauthorized();
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => null);
    throw new ApiError(res.status, data?.error ?? res.statusText);
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value;
    for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) onEvent(JSON.parse(line) as AskEvent);
    }
  }
  if (buf.trim()) onEvent(JSON.parse(buf) as AskEvent);
}

const qs = (o: Record<string, string | number | undefined>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined) p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
};

export const api = {
  me: () => req<{ ok: true }>("GET", "/me"),
  login: (token: string) => req<{ ok: true }>("POST", "/login", { token }),
  logout: () => req<{ ok: true }>("POST", "/logout"),

  inbox: (o: { all?: boolean; limit?: number; before?: string; tab?: Tab }) =>
    req<Page & { unread: number; tabs: TabCounts }>("GET", `/inbox${qs({ all: o.all ? 1 : 0, limit: o.limit, before: o.before, tab: o.tab })}`),
  folders: () => req<AccountTree[]>("GET", "/folders"),
  folderMessages: (id: number, o: { limit?: number; before?: string; refresh?: boolean }) =>
    req<Page>("GET", `/folders/${id}/messages${qs({ limit: o.limit, before: o.before, refresh: o.refresh ? 1 : undefined })}`),
  message: (id: number) => req<MessageDetail>("GET", `/messages/${id}`),
  setSeen: (id: number, seen: boolean) => req<{ ok: true }>("POST", `/messages/${id}/seen`, { seen }),
  archive: (id: number) => req<{ ok: true }>("POST", `/messages/${id}/archive`),
  archiveMany: (ids: number[]) => req<{ ok: boolean; archived: number; failed: Array<{ accountId: number; count: number; error: string }> }>("POST", "/messages/archive", { ids }),
  moveMany: (ids: number[], folderId: number) => req<{ ok: true; moved: number; folder: string }>("POST", "/messages/move", { ids, folderId }),
  move: (id: number, folderId: number) => req<{ ok: true; folder: string }>("POST", `/messages/${id}/move`, { folderId }),
  syncAccount: (id: number) => req<{ ok: true }>("POST", `/accounts/${id}/sync`),

  triage: (id: number) => req<Triage>("POST", `/messages/${id}/triage`),
  aiSettings: () => req<AiSettings>("GET", "/settings/ai"),
  saveAiSettings: (p: AiPatch) => req<AiSettings>("PUT", "/settings/ai", p),
  testAi: () => req<Record<"jev" | "claude", { ok: boolean; error?: string }>>("POST", "/settings/ai/test"),

  mcpSettings: () => req<McpSettings>("GET", "/settings/mcp"),
  rotateMcpToken: () => req<McpSettings>("POST", "/settings/mcp/token"),
  revokeMcpToken: () => req<McpSettings>("DELETE", "/settings/mcp/token"),
  setMcpWrites: (allowWrites: boolean) => req<McpSettings>("PUT", "/settings/mcp", { allowWrites }),
  revokeMcpClient: (id: string) => req<McpSettings>("DELETE", `/settings/mcp/clients/${encodeURIComponent(id)}`),

  calEvents: (start: Date, end: Date) => req<CalEvent[]>("GET", `/cal/events${qs({ start: start.toISOString(), end: end.toISOString() })}`),
  calendars: () => req<Calendar[]>("GET", "/cal/calendars"),
  setCalendar: (id: number, patch: { visible?: boolean; colour?: string }) => req<{ ok: true }>("PATCH", `/cal/calendars/${id}`, patch),
  createEvent: (e: EventInput & { calendarId: number; title: string; start: string; end: string; repeat?: string }) => req<{ ok: true; objectId: number }>("POST", "/cal/events", e),
  updateEvent: (objectId: number, e: EventInput & { scope: "all" | "this"; recurrenceId?: string | null }) => req<{ ok: true }>("PATCH", `/cal/events/${objectId}`, e),
  deleteEvent: (objectId: number, scope: "all" | "this", recurrenceId?: string | null) =>
    req<{ ok: true }>("DELETE", `/cal/events/${objectId}${qs({ scope, recurrenceId: recurrenceId ?? undefined })}`),
  /** Email the saved event to these invitees. */
  sendInvites: (objectId: number, to: string[], tz: string) =>
    req<{ ok: true; sentAt: string; accepted: string[]; rejected: string[] }>("POST", `/cal/events/${objectId}/invites`, { to, tz }),
  calAccounts: () => req<CalAccount[]>("GET", "/cal/accounts"),
  addCalAccount: (a: { preset: "nextcloud" | "other"; serverUrl: string; username: string; password: string; name?: string }) =>
    req<{ id: number; calendars: string[] }>("POST", "/cal/accounts", a),
  deleteCalAccount: (id: number) => req<null>("DELETE", `/cal/accounts/${id}`),
  syncCalendars: () => req<{ ok: true }>("POST", "/cal/sync"),

  today: (start: Date, tz: string) => req<Today>("GET", `/today${qs({ start: start.toISOString(), tz, days: 4 })}`),
  todayBrief: (start: Date, tz: string, force = false) =>
    req<{ brief: Brief | null; briefError: string | null }>("POST", "/today/brief", { start: start.toISOString(), tz, force }),

  todayBackground: (date: string) => req<{ background: Background | null }>("GET", `/today/background${qs({ date })}`),
  notSpam: (id: number, trust = true) => req<NotSpamResult>("POST", `/messages/${id}/not-spam`, { trust }),
  trusted: () => req<{ entries: TrustedSender[] }>("GET", "/trusted"),
  addTrusted: (sender: string) => req<{ entry: TrustedSender }>("POST", "/trusted", { sender }),
  removeTrusted: (id: number) => req<{ ok: true }>("DELETE", `/trusted/${id}`),
  blocklist: () => req<{ entries: BlockEntry[] }>("GET", "/blocklist"),
  blockPreview: (sender: string, kind: BlockKind) => req<BlockPreview>("GET", `/blocklist/preview${qs({ sender, kind })}`),
  block: (b: { sender: string; kind: BlockKind; action: BlockAction; moveExisting: boolean }) => req<{ entry: BlockEntry; moved: number }>("POST", "/blocklist", b),
  blockMany: (b: { senders: string[]; action: BlockAction; moveExisting: boolean }) =>
    req<{ blocked: string[]; skipped: Array<{ sender: string; error: string }>; moved: number }>("POST", "/blocklist/many", b),
  unblock: (id: number) => req<{ ok: true }>("DELETE", `/blocklist/${id}`),
  nextBackground: (date: string) => req<{ background: Background }>("POST", "/today/background/next", { date }),
  backgroundSettings: () => req<BackgroundSettings>("GET", "/settings/background"),
  saveBackgroundSettings: (p: { enabled?: boolean; query?: string; unsplashKey?: string }) => req<BackgroundSettings>("PUT", "/settings/background", p),

  search: (q: string, scope: "local" | "server") =>
    req<{ scope: string; items: MessageItem[]; errors?: Array<{ accountId: number; error: string }> }>("GET", `/search${qs({ q, scope })}`),

  draft: (id: number, mode: ReplyMode) => req<Draft>("GET", `/messages/${id}/draft?mode=${mode}`),
  send: (d: Draft) => req<SendResult>("POST", "/send", d),
  /** Local and instant; `refresh` also asks the server to look for drafts made in other apps (in the background). */
  drafts: (refresh = false) => req<Page>("GET", `/drafts${refresh ? "" : "?refresh=0"}`),
  openDraft: (id: number) => req<Draft & { draftId: number }>("GET", `/drafts/${id}`),
  saveDraft: (d: Draft) => req<{ draftId: number }>("POST", "/drafts", d),
  deleteDraft: (id: number) => req<{ ok: true }>("DELETE", `/drafts/${id}`),
  contacts: (q: string) => req<Array<{ name: string | null; address: string; label: string }>>("GET", `/contacts${qs({ q })}`),
  smtpTest: (accountId: number) => req<{ ok: boolean; error?: string }>("POST", `/accounts/${accountId}/smtp-test`),
  updateAccount: (id: number, p: { fromName?: string | null; smtpHost?: string; smtpPort?: number; smtpSecure?: boolean }) => req<Account>("PATCH", `/accounts/${id}`, p),

  unsubscribe: (id: number) => req<{ ok: boolean; status?: number; error?: string; unsubscribed?: Unsubscribed | null }>("POST", `/messages/${id}/unsubscribe`),
  unsubscribeRequested: (id: number, method: "web" | "email") => req<{ unsubscribed: Unsubscribed | null }>("POST", `/messages/${id}/unsubscribe/requested`, { method }),
  allowImages: (site: string) => req<string[]>("POST", "/images/allowed", { site }),
  disallowImages: (site: string) => req<string[]>("DELETE", `/images/allowed/${encodeURIComponent(site)}`),

  accounts: () => req<Account[]>("GET", "/accounts"),
  addAccount: (a: NewAccount) => req<Account>("POST", "/accounts", a),
  deleteAccount: (id: number) => req<null>("DELETE", `/accounts/${id}`),
};
