import { useEffect, useState } from "react";
import { api, ApiError, type BlockAction, type BlockEntry, type BlockKind, type TrustedSender, type Account, type AccountTree, type AiSettings, type BackgroundSettings, type CalAccount, type Calendar, type McpSettings, type NewAccount } from "../api";
import { accountColour, splitAccountName } from "../lib/format";
import { DEFAULT_APPEARANCE, EDITABLE_TOKENS, FONTS, effectiveScheme, exportTheme, importTheme, isCustomised, lastAccentAdjusted, loadAppearance, saveAppearance, type Appearance, type FontChoice, type ThemeMode, type ThemeName } from "../lib/theme";
import { contrast, normHex } from "../lib/color";
import { IconClose, IconRefresh, IconTrash } from "./Icons";

type Provider = NonNullable<NewAccount["preset"]> | "other";
const PROVIDER_LABEL: Record<Provider, string> = {
  gmail: "Gmail", icloud: "iCloud", fastmail: "Fastmail", yahoo: "Yahoo", aol: "AOL", spacemail: "Spacemail", other: "Other IMAP",
};
const ext = (href: string, text: string) => <a href={href} target="_blank" rel="noreferrer">{text}</a>;
/** Where to get the password each provider wants. */
const PASSWORD_HINT: Partial<Record<Provider, React.ReactNode>> = {
  gmail: <>Gmail needs an {ext("https://myaccount.google.com/apppasswords", "app password")} (2-Step Verification must be on).</>,
  icloud: <>Use an app-specific password: {ext("https://account.apple.com", "account.apple.com")} → Sign-In and Security → App-Specific Passwords (two-factor authentication must be on).</>,
  fastmail: <>Use an app password with IMAP and SMTP access: Fastmail → Settings → Privacy &amp; Security → {ext("https://www.fastmail.help/hc/en-us/articles/360058752854", "App passwords")}.</>,
  yahoo: <>Use an app password: {ext("https://login.yahoo.com/account/security", "Yahoo account security")} → Generate app password.</>,
  aol: <>Use an app password: {ext("https://login.aol.com/account/security", "AOL account security")} → Generate app password.</>,
};
/** Providers whose login can differ from the address you send as. */
const USERNAME_HINT: Partial<Record<Provider, string>> = {
  icloud: "Only for a custom domain: sign in with your @icloud.com address.",
  other: "Leave empty to use the email address.",
};

export type SettingsTab = "accounts" | "calendars" | "ai" | "today" | "appearance" | "blocked" | "mcp" | "about";

export function Settings({ tree, onClose, onChanged, onSignOut, initialTab = "accounts" }: { tree: AccountTree[]; onClose: () => void; onChanged: () => void; onSignOut: () => void; initialTab?: SettingsTab }) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const load = () => api.accounts().then(setAccounts).catch(() => {});
  useEffect(() => void load(), []);
  useEffect(() => {
    const on = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    addEventListener("keydown", on);
    return () => removeEventListener("keydown", on);
  }, [onClose]);
  const status = new Map(tree.map((t) => [t.id, t.sync]));

  const remove = async (a: Account) => {
    if (!confirm(`Remove ${a.name}? Cached mail for it is deleted here (nothing changes on the mail server).`)) return;
    await api.deleteAccount(a.id);
    await load();
    onChanged();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="Settings" onClick={(e) => e.stopPropagation()}>
        <aside className="modal-nav">
          <div className="sidebar-title">Settings</div>
          <button className={`nav-item ${tab === "accounts" ? "active" : ""}`} onClick={() => setTab("accounts")}>Accounts</button>
          <button className={`nav-item ${tab === "calendars" ? "active" : ""}`} onClick={() => setTab("calendars")}>Calendars</button>
          <button className={`nav-item ${tab === "ai" || tab === "mcp" ? "active" : ""}`} onClick={() => setTab("ai")}>AI</button>
          <button className={`nav-item ${tab === "today" ? "active" : ""}`} onClick={() => setTab("today")}>Today</button>
          <button className={`nav-item ${tab === "appearance" ? "active" : ""}`} onClick={() => setTab("appearance")}>Appearance</button>
          <button className={`nav-item ${tab === "blocked" ? "active" : ""}`} onClick={() => setTab("blocked")}>Senders</button>
          <button className={`nav-item ${tab === "about" ? "active" : ""}`} onClick={() => setTab("about")}>About</button>
          <div className="grow" />
          <button className="nav-item" onClick={onSignOut}>Sign out</button>
        </aside>
        <div className="modal-body">
          <button className="icon-btn modal-close" onClick={onClose} aria-label="Close"><IconClose /></button>
          {tab === "accounts" ? (
            <>
              <h2>Accounts</h2>
              <ul className="account-list">
                {accounts.map((a) => {
                  const s = status.get(a.id);
                  const { label, email } = splitAccountName(a.name, a.email);
                  return (
                    <li key={a.id}>
                      <span className="dot big" style={{ background: accountColour(a.id, a.colour) }} />
                      <div className="grow minw0">
                        <div className="ellipsis"><strong>{label}</strong> <span className="muted">{email}</span></div>
                        <div className="muted small ellipsis">
                          {a.imapHost}:{a.imapPort} · <span className={`state ${s?.state ?? ""}`}>{s?.state ?? "not running"}</span>
                          {s?.lastError && <> · <span className="err-text">{s.lastError}</span></>}
                        </div>
                      </div>
                      <SendingSettings account={a} onSaved={load} />
                      <button className="icon-btn" title="Remove account" onClick={() => remove(a)}><IconTrash size={16} /></button>
                    </li>
                  );
                })}
                {accounts.length === 0 && <li className="muted">No accounts yet.</li>}
              </ul>
              <AddAccount onAdded={async () => { await load(); onChanged(); }} />
            </>
          ) : tab === "calendars" ? (
            <CalendarsTab onChanged={onChanged} />
          ) : tab === "ai" || tab === "mcp" ? (
            <AiSection accounts={accounts} initial={tab === "mcp" ? "mcp" : "mail"} />
          ) : tab === "today" ? (
            <TodayTab onChanged={onChanged} />
          ) : tab === "appearance" ? (
            <AppearanceTab />
          ) : tab === "blocked" ? (
            <BlockedTab onChanged={onChanged} />
          ) : (
            <>
              <h2>About</h2>
              <p className="muted">Hakushi (白紙, "a clean slate"): a personal mail and calendar hub that runs on your own server. Open source, MIT licensed: <a href="https://github.com/smcelhinney/hakushi" target="_blank" rel="noreferrer">github.com/smcelhinney/hakushi</a>.</p>
              <p className="muted">Keyboard: <kbd>j</kbd>/<kbd>k</kbd> next/previous · <kbd>e</kbd> archive · <kbd>u</kbd> read/unread · <kbd>Esc</kbd> close.</p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function AddAccount({ onAdded }: { onAdded: () => void }) {
  const [provider, setProvider] = useState<Provider>("gmail");
  const [email, setEmail] = useState("");
  const [label, setLabel] = useState("");
  const [password, setPassword] = useState("");
  const [username, setUsername] = useState("");
  const [host, setHost] = useState("");
  const [port, setPort] = useState("993");
  const [ssl, setSsl] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const base = label.trim() || PROVIDER_LABEL[provider];
    const body: NewAccount = {
      email: email.trim(),
      password,
      ...(username.trim() && provider in USERNAME_HINT ? { username: username.trim() } : {}),
      name: base.includes(email.trim()) ? base : `${base} (${email.trim()})`,
      ...(provider === "other" ? { imapHost: host.trim(), imapPort: Number(port), imapSecure: ssl } : { preset: provider }),
    };
    try {
      await api.addAccount(body);
      setEmail(""); setLabel(""); setPassword(""); setUsername(""); setHost("");
      onAdded();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't add the account.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="add-account" onSubmit={submit}>
      <h3>Add account</h3>
      <div className="seg wrap">
        {(Object.keys(PROVIDER_LABEL) as Provider[]).map((p) => (
          <button type="button" key={p} className={provider === p ? "on" : ""} onClick={() => setProvider(p)}>{PROVIDER_LABEL[p]}</button>
        ))}
      </div>
      <label>Email<input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" /></label>
      <label>Label <span className="muted small">(optional; the address is added automatically)</span><input value={label} onChange={(e) => setLabel(e.target.value)} placeholder={PROVIDER_LABEL[provider]} /></label>
      {provider === "other" && (
        <div className="row-fields">
          <label className="grow">IMAP host<input required value={host} onChange={(e) => setHost(e.target.value)} placeholder="imap.example.com" /></label>
          <label className="w-port">Port<input required inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value)} /></label>
          <label className="check"><input type="checkbox" checked={ssl} onChange={(e) => setSsl(e.target.checked)} /> SSL</label>
        </div>
      )}
      {USERNAME_HINT[provider] && (
        <label>
          Username <span className="muted small">(optional)</span>
          <input autoComplete="off" value={username} onChange={(e) => setUsername(e.target.value)} placeholder={provider === "icloud" ? "you@icloud.com" : email || "you@example.com"} />
          <span className="hint">{USERNAME_HINT[provider]}</span>
        </label>
      )}
      <label>
        Password
        <input type="password" required autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        {PASSWORD_HINT[provider] && <span className="hint">{PASSWORD_HINT[provider]}</span>}
      </label>
      {error && <div className="form-error">{error}</div>}
      <button className="btn primary" disabled={busy}>{busy ? "Testing login…" : "Add account"}</button>
    </form>
  );
}

const MODELS: Array<{ id: string; label: string; note: string }> = [
  { id: "claude-opus-5-5", label: "Claude Opus 5.5", note: "best summaries; ~$4 / $20 per M tokens" },
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", note: "~$2 / $10 per M tokens" },
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5", note: "fastest, cheapest; ~$0.10 / $0.50 per M tokens" },
];

function AiTab({ accounts }: { accounts: Account[] }) {
  const [s, setS] = useState<AiSettings | null>(null);
  const [jevKey, setJevKey] = useState("");
  const [claudeKey, setClaudeKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [test, setTest] = useState<Record<string, { ok: boolean; error?: string }> | null>(null);
  useEffect(() => void api.aiSettings().then(setS).catch(() => {}), []);
  if (!s) return <p className="muted">Loading…</p>;

  const save = async (patch: Parameters<typeof api.saveAiSettings>[0], note = "Saved.") => {
    setBusy(true);
    setMsg(null);
    try {
      setS(await api.saveAiSettings(patch));
      setMsg(note);
    } catch (e) {
      setMsg(e instanceof ApiError ? e.message : "Couldn't save.");
    } finally {
      setBusy(false);
    }
  };
  const saveKeys = async () => {
    await save({ ...(jevKey ? { jevKey } : {}), ...(claudeKey ? { claudeKey } : {}) }, "Keys saved.");
    setJevKey("");
    setClaudeKey("");
  };
  const runTest = async () => {
    setTest(null);
    setTest(await api.testAi().catch(() => ({ jev: { ok: false, error: "request failed" }, claude: { ok: false, error: "request failed" } })));
  };
  const toggleAccount = (id: number) =>
    save({ excludedAccounts: s.excludedAccounts.includes(id) ? s.excludedAccounts.filter((x) => x !== id) : [...s.excludedAccounts, id] });

  return (
    <div className="ai-settings">
      <p className="muted small">
        New inbox mail is sorted by <strong>Jev</strong> (spam, category, needs a reply). <strong>Claude</strong> writes one-line summaries for
        personal mail, bookings and anything that needs a reply. The sender, subject and the first part of the message go to these providers.
        With a Claude key, <strong>Ask AI</strong> in the reader answers questions about the open email; only then is that whole email sent to Claude.
      </p>

      <label className="check big">
        <input type="checkbox" checked={s.enabled} disabled={busy} onChange={(e) => save({ enabled: e.target.checked })} />
        Sort new mail with AI
      </label>

      <h3>API keys</h3>
      <label>
        TypeSafe (Jev) key {s.keys.jev && <span className="saved">saved</span>}
        <input type="password" autoComplete="off" value={jevKey} onChange={(e) => setJevKey(e.target.value)} placeholder={s.keys.jev ? "•••••••• (enter to replace)" : "From console.typesafe.ai/keys"} />
      </label>
      <label>
        Anthropic (Claude) key {s.keys.claude && <span className="saved">saved</span>}
        <input type="password" autoComplete="off" value={claudeKey} onChange={(e) => setClaudeKey(e.target.value)} placeholder={s.keys.claude ? "•••••••• (enter to replace)" : "sk-ant-…"} />
      </label>
      <div className="btn-row">
        <button className="btn primary" disabled={busy || (!jevKey && !claudeKey)} onClick={saveKeys}>Save keys</button>
        <button className="btn" disabled={busy || (!s.keys.jev && !s.keys.claude)} onClick={runTest}>Test keys</button>
        {s.keys.claude && <button className="btn ghost small" onClick={() => save({ claudeKey: "" }, "Claude key removed.")}>Remove Claude key</button>}
      </div>
      {test && (
        <div className="small">
          {(["jev", "claude"] as const).map((k) => (
            <div key={k} className={test[k]?.ok ? "ok-text" : "err-text"}>
              {k === "jev" ? "Jev" : "Claude"}: {test[k]?.ok ? "working" : test[k]?.error}
            </div>
          ))}
        </div>
      )}

      <h3>Summary model</h3>
      <div className="radio-list">
        {MODELS.map((m) => (
          <label key={m.id} className="check">
            <input type="radio" name="model" checked={s.summaryModel === m.id} onChange={() => save({ summaryModel: m.id })} />
            <span><strong>{m.label}</strong> <span className="muted small">{m.note}</span></span>
          </label>
        ))}
      </div>

      <h3>Today brief model</h3>
      <p className="muted small">Writes the brief on the Today screen. Runs only when your unread mail or upcoming events change, so even Opus costs well under a cent each time.</p>
      <div className="radio-list">
        {MODELS.map((m) => (
          <label key={m.id} className="check">
            <input type="radio" name="briefModel" checked={s.briefModel === m.id} onChange={() => save({ briefModel: m.id })} />
            <span><strong>{m.label}</strong></span>
          </label>
        ))}
      </div>

      <h3>Accounts</h3>
      <p className="muted small">Untick an account to keep its mail away from AI entirely.</p>
      <div className="radio-list">
        {accounts.map((a) => (
          <label key={a.id} className="check">
            <input type="checkbox" checked={!s.excludedAccounts.includes(a.id)} onChange={() => toggleAccount(a.id)} />
            <span>{splitAccountName(a.name, a.email).label} <span className="muted small">{splitAccountName(a.name, a.email).email}</span></span>
          </label>
        ))}
      </div>

      <p className="muted small">
        Sorted so far: {s.stats.triaged} · waiting: {s.stats.pending}
        {s.stats.lastError && <> · <span className="err-text">last error: {s.stats.lastError}</span></>}
      </p>
      {msg && <p className="small">{msg}</p>}
    </div>
  );
}

function McpTab() {
  const [s, setS] = useState<McpSettings | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  useEffect(() => void api.mcpSettings().then(setS).catch(() => {}), []);
  if (!s) return <p className="muted">Loading…</p>;

  const url = `${location.origin}/mcp`;
  const command = `claude mcp add --transport http hakushi ${url} --header "Authorization: Bearer ${token ?? "<your MCP token>"}"`;
  const copy = async (label: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(label);
      setTimeout(() => setCopied(null), 1500);
    } catch {
      /* clipboard needs https or localhost; select manually */
    }
  };
  const rotate = async () => {
    if (s.hasToken && !confirm("Replace the MCP token? Clients using the old one stop working.")) return;
    const r = await api.rotateMcpToken();
    setToken(r.token ?? null);
    setS(r);
  };

  return (
    <div className="ai-settings">
      <p className="muted small">
        Lets AI assistants list, search and read your mail and calendars through this hub. Email content is untrusted, so write tools are off
        unless you turn them on.
      </p>

      <h3>Claude.ai and ChatGPT</h3>
      <p className="muted small">
        Add a custom connector with the server URL below. You'll be sent here to sign in and approve it, no token needed.
        Claude: <em>Settings → Connectors → Add custom connector</em>. ChatGPT: <em>Settings → Apps &amp; Connectors → Create</em>.
      </p>
      <label>Server URL<div className="code-box"><code>{url}</code><button className="btn small" onClick={() => copy("url2", url)}>{copied === "url2" ? "Copied" : "Copy"}</button></div></label>
      <h3>Connected apps</h3>
      {s.clients.length === 0 ? (
        <p className="small muted">None yet.</p>
      ) : (
        <ul className="account-list">
          {s.clients.map((cl) => (
            <li key={cl.clientId}>
              <div className="grow minw0">
                <div className="ellipsis"><strong>{cl.name ?? "Unnamed app"}</strong> <span className="muted small">{cl.redirectHost}</span></div>
                <div className="muted small">
                  {cl.connected ? <span className="ok-text">connected</span> : "not signed in"} · added {new Date(cl.createdAt.replace(" ", "T") + "Z").toLocaleDateString()}
                  {cl.lastUsedAt && <> · last used {new Date(cl.lastUsedAt.replace(" ", "T") + "Z").toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</>}
                </div>
              </div>
              <button className="btn small" onClick={async () => { if (confirm(`Disconnect ${cl.name ?? "this app"}? It will need to be approved again.`)) setS(await api.revokeMcpClient(cl.clientId)); }}>Disconnect</button>
            </li>
          ))}
        </ul>
      )}

      <h3>Token (Claude Code, scripts)</h3>
      {token ? (
        <>
          <div className="code-box"><code>{token}</code><button className="btn small" onClick={() => copy("token", token)}>{copied === "token" ? "Copied" : "Copy"}</button></div>
          <p className="small warn-text">Copy it now: it won't be shown again.</p>
        </>
      ) : (
        <p className="small muted">{s.hasToken ? "A token is set. Generate a new one to replace it." : "No token yet."}</p>
      )}
      <div className="btn-row">
        <button className="btn primary" onClick={rotate}>{s.hasToken ? "Generate new token" : "Generate token"}</button>
        {s.hasToken && <button className="btn ghost small" onClick={async () => { setToken(null); setS(await api.revokeMcpToken()); }}>Revoke</button>}
      </div>

      <label>Claude Code<div className="code-box"><code>{command}</code><button className="btn small" onClick={() => copy("cmd", command)}>{copied === "cmd" ? "Copied" : "Copy"}</button></div></label>

      <h3>Permissions</h3>
      <label className="check">
        <input type="checkbox" checked={s.allowWrites} onChange={async (e) => setS(await api.setMcpWrites(e.target.checked))} />
        <span>Allow write tools (<code>create_event</code>, <code>mark_read</code>, <code>archive</code>)</span>
      </label>

    </div>
  );
}

function CalendarsTab({ onChanged }: { onChanged: () => void }) {
  const [accounts, setAccounts] = useState<CalAccount[]>([]);
  const [cals, setCals] = useState<Calendar[]>([]);
  const [preset, setPreset] = useState<"nextcloud" | "other">("nextcloud");
  const [serverUrl, setServerUrl] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const load = async () => {
    const [a, c] = await Promise.all([api.calAccounts(), api.calendars()]).catch(() => [[], []] as [CalAccount[], Calendar[]]);
    setAccounts(a);
    setCals(c);
  };
  useEffect(() => {
    void load();
    const t = setInterval(load, 4000); // first sync runs in the background
    return () => clearInterval(t);
  }, []);

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const r = await api.addCalAccount({ preset, serverUrl: serverUrl.trim(), username: username.trim(), password });
      setNote(`Connected. Found ${r.calendars.length} calendar${r.calendars.length === 1 ? "" : "s"}: ${r.calendars.join(", ")}. Syncing now…`);
      setPassword("");
      await load();
      onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't connect.");
    } finally {
      setBusy(false);
    }
  };
  const remove = async (a: CalAccount) => {
    if (!confirm(`Remove ${a.name}? Its cached events are deleted here (nothing changes on the server).`)) return;
    await api.deleteCalAccount(a.id);
    await load();
    onChanged();
  };
  const toggle = async (c: Calendar) => {
    setCals((cs) => cs.map((x) => (x.id === c.id ? { ...x, visible: !c.visible } : x)));
    await api.setCalendar(c.id, { visible: !c.visible });
    onChanged();
  };

  return (
    <>
      <h2>Calendars</h2>
      <ul className="account-list">
        {accounts.map((a) => (
          <li key={a.id} className="cal-account">
            <div className="grow minw0">
              <div className="ellipsis"><strong>{a.name}</strong></div>
              <div className="muted small ellipsis">
                {a.serverUrl} · <span className={`state ${a.sync?.state ?? ""}`}>{a.sync?.state ?? "not running"}</span>
                {(a.sync?.lastError ?? a.lastError) && <> · <span className="err-text">{a.sync?.lastError ?? a.lastError}</span></>}
              </div>
              <div className="cal-list">
                {cals.filter((c) => c.accountId === a.id).map((c) => (
                  <label key={c.id} className="cal-toggle">
                    <input type="checkbox" checked={c.visible} onChange={() => toggle(c)} />
                    <span className="cal-swatch" style={{ background: c.visible ? (c.colour ?? "#3b82f6") : "transparent", borderColor: c.colour ?? "#3b82f6" }} />
                    <span className="ellipsis">{c.name}</span> <span className="muted small">{c.events}</span>
                  </label>
                ))}
              </div>
            </div>
            <button className="icon-btn" title="Remove" onClick={() => remove(a)}><IconTrash size={16} /></button>
          </li>
        ))}
        {accounts.length === 0 && <li className="muted">No calendar accounts yet.</li>}
      </ul>

      <form className="add-account" onSubmit={add}>
        <h3>Add calendar account</h3>
        <div className="seg">
          <button type="button" className={preset === "nextcloud" ? "on" : ""} onClick={() => setPreset("nextcloud")}>Nextcloud</button>
          <button type="button" className={preset === "other" ? "on" : ""} onClick={() => setPreset("other")}>Other CalDAV</button>
        </div>
        <label>
          Server URL
          <input type="url" required value={serverUrl} onChange={(e) => setServerUrl(e.target.value)} placeholder={preset === "nextcloud" ? "https://nextcloud.example.com" : "https://caldav.example.com/"} />
          {preset === "nextcloud" && <span className="hint">Your Nextcloud address; <code>/remote.php/dav</code> is added for you.</span>}
        </label>
        <label>Username<input required autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} /></label>
        <label>
          Password
          <input type="password" required autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          {preset === "nextcloud" && <span className="hint">Use an app password: Nextcloud → Personal settings → Security → Devices &amp; sessions → Create new app password.</span>}
        </label>
        {error && <div className="form-error">{error}</div>}
        {note && <div className="ok-text small">{note}</div>}
        <button className="btn primary" disabled={busy}>{busy ? "Connecting…" : "Add calendars"}</button>
      </form>
    </>
  );
}

function TodayTab({ onChanged }: { onChanged: () => void }) {
  const [s, setS] = useState<BackgroundSettings | null>(null);
  const [key, setKey] = useState("");
  const [query, setQuery] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => void api.backgroundSettings().then((r) => { setS(r); setQuery(r.query); }).catch(() => {}), []);
  if (!s) return <p className="muted">Loading…</p>;
  const save = async (p: Parameters<typeof api.saveBackgroundSettings>[0], note = "Saved.") => {
    try {
      setS(await api.saveBackgroundSettings(p));
      setMsg(note);
      onChanged();
    } catch (e) {
      setMsg(e instanceof ApiError ? e.message : "Couldn't save.");
    }
  };
  return (
    <div className="ai-settings">
      <h2>Today</h2>
      <label className="check big">
        <input type="checkbox" checked={s.enabled} onChange={(e) => save({ enabled: e.target.checked })} />
        Daily background photo
      </label>
      <p className="muted small">
        A new photo every day. Without a key, photos come from Lorem Picsum (which serves Unsplash photos). With a free Unsplash access key
        you can pick a theme. Create an app at <a href="https://unsplash.com/oauth/applications" target="_blank" rel="noreferrer">unsplash.com/oauth/applications</a> and copy its Access Key.
      </p>
      <label>
        Unsplash access key {s.hasUnsplashKey && <span className="saved">saved</span>}
        <input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder={s.hasUnsplashKey ? "•••••••• (enter to replace)" : "Optional"} />
      </label>
      <label>
        Photo theme <span className="muted small">(Unsplash only)</span>
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="landscape nature" />
      </label>
      <div className="btn-row">
        <button className="btn primary" onClick={async () => { await save({ query, ...(key ? { unsplashKey: key } : {}) }, "Saved. Today will pick a new photo."); setKey(""); }}>Save</button>
        {s.hasUnsplashKey && <button className="btn ghost small" onClick={() => save({ unsplashKey: "" }, "Unsplash key removed.")}>Remove key</button>}
      </div>
      {msg && <p className="small">{msg}</p>}
    </div>
  );
}

function SendingSettings({ account, onSaved }: { account: Account; onSaved: () => void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(account.fromName ?? "");
  const [host, setHost] = useState(account.smtpHost ?? "");
  const [port, setPort] = useState(String(account.smtpPort ?? 465));
  const [status, setStatus] = useState<string | null>(null);
  if (!open) {
    return (
      <button className="btn ghost small" onClick={() => setOpen(true)} title={account.smtpHost ? `Sends via ${account.smtpHost}` : "Outgoing server not set"}>
        {account.smtpHost ? "Sending" : "Set up sending"}
      </button>
    );
  }
  const save = async () => {
    await api.updateAccount(account.id, { fromName: name.trim() || null, ...(host.trim() ? { smtpHost: host.trim(), smtpPort: Number(port) || 465, smtpSecure: Number(port) === 465 } : {}) });
    setStatus("Saved.");
    onSaved();
  };
  const test = async () => {
    setStatus("Checking…");
    await save();
    const r = await api.smtpTest(account.id).catch((e) => ({ ok: false, error: e instanceof ApiError ? e.message : "failed" }));
    setStatus(r.ok ? "Sending works (nothing was sent)." : `Problem: ${r.error}`);
  };
  return (
    <div className="sending-panel" onClick={(e) => e.stopPropagation()}>
      <label>Your name (shown to recipients)<input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Alex Smith" /></label>
      <div className="row-fields">
        <label className="grow">Outgoing (SMTP) server<input value={host} onChange={(e) => setHost(e.target.value)} placeholder="smtp.example.com" /></label>
        <label className="w-port">Port<input inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value)} /></label>
      </div>
      <p className="muted small">Uses the same username and password as incoming mail.</p>
      <div className="btn-row">
        <button className="btn primary small" onClick={save}>Save</button>
        <button className="btn small" onClick={test}>Test sending</button>
        <button className="btn ghost small" onClick={() => setOpen(false)}>Close</button>
        {status && <span className={`small ${status.startsWith("Problem") ? "err-text" : "muted"}`}>{status}</span>}
      </div>
    </div>
  );
}

/** AI settings: mail sorting/summaries and the MCP connector, as two tabs. */
function AiSection({ accounts, initial }: { accounts: Account[]; initial: "mail" | "mcp" }) {
  const [sub, setSub] = useState<"mail" | "mcp" | "log">(initial);
  return (
    <>
      <h2>AI</h2>
      <div className="seg sub-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={sub === "mail"} className={sub === "mail" ? "on" : ""} onClick={() => setSub("mail")}>Mail settings</button>
        <button type="button" role="tab" aria-selected={sub === "mcp"} className={sub === "mcp" ? "on" : ""} onClick={() => setSub("mcp")}>MCP</button>
        <button type="button" role="tab" aria-selected={sub === "log"} className={sub === "log" ? "on" : ""} onClick={() => setSub("log")}>Log</button>
      </div>
      {sub === "mail" ? <AiTab accounts={accounts} /> : sub === "mcp" ? <McpTab /> : <McpLogTab />}
    </>
  );
}

/** Every MCP tool call: when, which app, which tool, the arguments, and whether it worked. */
function McpLogTab() {
  const [log, setLog] = useState<McpSettings["log"] | null>(null);
  const [busy, setBusy] = useState(false);
  const load = async () => {
    setBusy(true);
    try {
      setLog((await api.mcpSettings()).log);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => void load(), []);
  const who = (c: string | null) => (c?.startsWith("oauth:") ? c.slice(6) : c?.includes("Claude-User") ? "Claude" : c?.startsWith("node") ? "script" : (c ?? "—"));
  return (
    <div className="log-tab">
      <div className="btn-row">
        <p className="muted small grow">The latest MCP tool calls from connected apps (newest first, last 50). Arguments never include tokens.</p>
        <button className={`icon-btn ${busy ? "spin" : ""}`} onClick={load} aria-label="Refresh log" title="Refresh"><IconRefresh size={16} /></button>
      </div>
      {!log ? (
        <p className="muted">Loading…</p>
      ) : log.length === 0 ? (
        <p className="small muted">No calls yet.</p>
      ) : (
        <table className="log-table">
          <thead><tr><th>When</th><th>App</th><th>Tool</th><th>Arguments</th><th /></tr></thead>
          <tbody>
            {log.map((l, i) => (
              <tr key={i} className={l.ok ? "" : "failed"}>
                <td className="nowrap muted">{new Date(l.at.replace(" ", "T") + "Z").toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</td>
                <td className="nowrap">{who(l.client)}</td>
                <td className="nowrap"><strong>{l.tool}</strong></td>
                <td className="args"><code>{l.args !== "{}" ? l.args : ""}</code></td>
                <td className="nowrap">{l.ok ? <span className="ok-text">ok</span> : <span className="err-text">failed</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

const THEMES: Array<{ id: ThemeName; label: string; note: string; swatches: string[] }> = [
  { id: "hakushi", label: "Hakushi", note: "Paper and ink, one drop of vermilion.", swatches: ["#F6F1E7", "#1E1C1A", "#C2412D"] },
  { id: "classic", label: "Classic", note: "The original dark look with a blue accent.", swatches: ["#1b1c20", "#e8e9eb", "#3b82f6"] },
];
const MODES: Array<{ id: ThemeMode; label: string }> = [
  { id: "system", label: "System" },
  { id: "light", label: "Light" },
  { id: "dark", label: "Dark" },
];
const ACCENTS: Array<{ label: string; color: string }> = [
  { label: "Vermilion", color: "#c2412d" },
  { label: "Indigo", color: "#4f46e5" },
  { label: "Teal", color: "#0f766e" },
  { label: "Forest", color: "#2f7d4f" },
  { label: "Plum", color: "#8e3b8f" },
  { label: "Amber", color: "#b45309" },
  { label: "Rose", color: "#be185d" },
  { label: "Graphite", color: "#4b5563" },
];
const FONT_CHOICES: Array<{ id: FontChoice; label: string; family?: string }> = [
  { id: "theme", label: "Theme default" },
  { id: "outfit", label: "Outfit", family: FONTS.outfit },
  { id: "system", label: "System", family: FONTS.system },
  { id: "atkinson", label: "Atkinson Hyperlegible", family: FONTS.atkinson },
];
/** Pairs that must stay readable, checked for the mode being edited. */
const CONTRAST_CHECKS: Array<{ fg: string; bg: string; label: string; min: number }> = [
  { fg: "text", bg: "bg-list", label: "Text on the message list", min: 4.5 },
  { fg: "text", bg: "bg-reader", label: "Text in the reader", min: 4.5 },
  { fg: "text-dim", bg: "bg-list", label: "Secondary text on the list", min: 4.5 },
  { fg: "muted", bg: "bg-list", label: "Captions on the list", min: 4.5 },
  { fg: "muted", bg: "bg-sidebar", label: "Captions in the sidebar", min: 4.5 },
  { fg: "on-primary", bg: "primary", label: "Primary button text", min: 4.5 },
  { fg: "accent", bg: "bg-list", label: "Accent on the list", min: 4.5 },
  { fg: "danger", bg: "bg-list", label: "Errors on the list", min: 4.5 },
];
const readToken = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim();

/** Theme, mode, accent, density, font and custom colours, saved in this browser. */
function AppearanceTab() {
  const [a, setA] = useState<Appearance>(loadAppearance);
  const [, setTick] = useState(0); // re-read computed colours after a change
  const [io, setIo] = useState<{ open: "export" | "import" | null; text: string; message: string | null }>({ open: null, text: "", message: null });
  const change = (next: Appearance) => {
    setA(next);
    saveAppearance(next);
    setTick((t) => t + 1);
  };
  const scheme = effectiveScheme(a);
  const setToken = (name: string, value: string | null) => {
    const mine = { ...a.overrides[scheme] };
    if (value) mine[name] = value;
    else delete mine[name];
    change({ ...a, overrides: { ...a.overrides, [scheme]: mine } });
  };
  const failing = CONTRAST_CHECKS.map((c) => ({ ...c, ratio: contrast(readToken(c.fg), readToken(c.bg)) })).filter((c) => c.ratio < c.min);
  const customCount = Object.keys(a.overrides.light).length + Object.keys(a.overrides.dark).length;

  return (
    <>
      <h2>Appearance</h2>
      <p className="muted">Saved in this browser.</p>

      <h3 className="appearance-h">Theme</h3>
      <div className="theme-choices" role="radiogroup" aria-label="Theme">
        {THEMES.map((t) => (
          <button key={t.id} type="button" role="radio" aria-checked={a.name === t.id} className={`theme-choice ${a.name === t.id ? "on" : ""}`} onClick={() => change({ ...a, name: t.id })}>
            <span className="theme-swatches" aria-hidden="true">
              {t.swatches.map((c) => <span key={c} style={{ background: c }} />)}
            </span>
            <strong>{t.label}</strong>
            <span className="muted small">{t.note}</span>
          </button>
        ))}
      </div>

      <h3 className="appearance-h">Mode</h3>
      <div className="seg" role="radiogroup" aria-label="Mode">
        {MODES.map((m) => (
          <button key={m.id} type="button" role="radio" aria-checked={a.mode === m.id} className={a.mode === m.id ? "on" : ""} onClick={() => change({ ...a, mode: m.id })}>
            {m.label}
          </button>
        ))}
      </div>

      <h3 className="appearance-h">Accent</h3>
      <p className="muted small appearance-hint">Unread dots, counts, links, focus rings and the calendar's now-line. Adjusted per mode so it stays readable.</p>
      <div className="accent-choices" role="radiogroup" aria-label="Accent colour">
        <button type="button" role="radio" aria-checked={!a.accent} className={`accent-choice theme-default ${!a.accent ? "on" : ""}`} onClick={() => change({ ...a, accent: null })} title="The theme's own accent">
          <span className="accent-dot" style={{ background: a.name === "classic" ? "#3b82f6" : "#c2412d" }} aria-hidden="true" />
          Theme
        </button>
        {ACCENTS.map((c) => (
          <button key={c.color} type="button" role="radio" aria-checked={a.accent === c.color} aria-label={c.label} title={c.label} className={`accent-choice swatch ${a.accent === c.color ? "on" : ""}`} onClick={() => change({ ...a, accent: c.color })}>
            <span className="accent-dot" style={{ background: c.color }} aria-hidden="true" />
          </button>
        ))}
        <label className={`accent-choice custom ${a.accent && !ACCENTS.some((c) => c.color === a.accent) ? "on" : ""}`} title="Pick any colour">
          <input type="color" value={a.accent ?? "#c2412d"} onChange={(e) => change({ ...a, accent: e.target.value.toLowerCase() })} aria-label="Custom accent colour" />
          Custom
        </label>
      </div>
      {a.accent && lastAccentAdjusted && (
        <p className="muted small appearance-note">Adjusted slightly in this mode so links and labels stay readable (WCAG AA).</p>
      )}

      <h3 className="appearance-h">Density</h3>
      <div className="seg" role="radiogroup" aria-label="Density">
        {(["comfortable", "compact"] as const).map((d) => (
          <button key={d} type="button" role="radio" aria-checked={a.density === d} className={a.density === d ? "on" : ""} onClick={() => change({ ...a, density: d })}>
            {d === "comfortable" ? "Comfortable" : "Compact"}
          </button>
        ))}
      </div>

      <h3 className="appearance-h">Font</h3>
      <div className="font-choices" role="radiogroup" aria-label="Font">
        {FONT_CHOICES.map((f) => (
          <button key={f.id} type="button" role="radio" aria-checked={a.font === f.id} className={`font-choice ${a.font === f.id ? "on" : ""}`} onClick={() => change({ ...a, font: f.id })} style={f.family ? { fontFamily: f.family } : undefined}>
            <span className="font-sample" aria-hidden="true">Aa</span>
            <span>{f.label}</span>
          </button>
        ))}
      </div>

      <details className="custom-colours" open={customCount > 0}>
        <summary>
          <h3>Custom colours</h3>
          <span className="muted small">{customCount ? `${customCount} changed` : "Optional"}</span>
        </summary>
        <p className="muted small">
          Editing the <strong>{scheme === "dark" ? "dark" : "light"}</strong> colours (the mode you're seeing). Switch Mode above to edit the other.
        </p>
        {EDITABLE_TOKENS.map((g) => (
          <div key={g.group} className="token-group">
            <div className="token-group-title muted small">{g.group}</div>
            {g.tokens.map((t) => {
              const custom = a.overrides[scheme][t.name];
              const value = normHex(custom ?? readToken(t.name)) ?? "#000000";
              return (
                <div key={t.name} className={`token-row ${custom ? "changed" : ""}`}>
                  <input type="color" id={`tok-${t.name}`} value={value} onChange={(e) => setToken(t.name, e.target.value.toLowerCase())} />
                  <label htmlFor={`tok-${t.name}`} className="grow">
                    {t.label} <code className="muted">--{t.name}</code>
                  </label>
                  {custom && (
                    <button type="button" className="link small" onClick={() => setToken(t.name, null)}>
                      Reset
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        ))}
        {failing.length > 0 && (
          <div className="banner warn-banner" role="status">
            <div>
              <strong>Hard to read in this mode:</strong>
              <ul>
                {failing.map((f) => (
                  <li key={f.label}>
                    {f.label}: {f.ratio.toFixed(1)}:1 (aim for {f.min}:1)
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}
        <div className="btn-row">
          <button type="button" className="btn small" onClick={() => setIo({ open: io.open === "export" ? null : "export", text: exportTheme(a), message: null })}>
            Export
          </button>
          <button type="button" className="btn small" onClick={() => setIo({ open: io.open === "import" ? null : "import", text: "", message: null })}>
            Import
          </button>
          {customCount > 0 && (
            <button type="button" className="btn small ghost" onClick={() => change({ ...a, overrides: { light: {}, dark: {} } })}>
              Clear custom colours
            </button>
          )}
        </div>
        {io.open === "export" && (
          <div className="theme-io">
            <textarea readOnly value={io.text} rows={8} aria-label="Theme JSON" onFocus={(e) => e.currentTarget.select()} />
            <button type="button" className="btn small" onClick={() => navigator.clipboard?.writeText(io.text).then(() => setIo({ ...io, message: "Copied." }), () => setIo({ ...io, message: "Select the text and copy it." }))}>
              Copy
            </button>
            {io.message && <span className="muted small">{io.message}</span>}
          </div>
        )}
        {io.open === "import" && (
          <div className="theme-io">
            <textarea value={io.text} rows={8} placeholder="Paste an exported theme, or a design system's tokens.json" aria-label="Theme JSON to import" onChange={(e) => setIo({ ...io, text: e.target.value, message: null })} />
            <button
              type="button"
              className="btn small primary"
              disabled={!io.text.trim()}
              onClick={() => {
                const r = importTheme(io.text, a);
                if ("error" in r) setIo({ ...io, message: r.error });
                else {
                  change(r.appearance);
                  setIo({ open: null, text: "", message: null });
                }
              }}
            >
              Apply
            </button>
            {io.message && <span className="form-error small">{io.message}</span>}
          </div>
        )}
      </details>

      {(isCustomised(a) || a.name !== "hakushi") && (
        <div className="appearance-reset">
          <button type="button" className="btn small ghost" onClick={() => change({ ...DEFAULT_APPEARANCE, mode: a.mode })}>
            Reset to Hakushi
          </button>
          <span className="muted small">Hakushi theme, its own accent, comfortable density, Outfit, no custom colours.</span>
        </div>
      )}
    </>
  );
}

const ACTION_LABEL: Record<BlockAction, string> = { junk: "Junk", trash: "Trash", archive: "Archive" };

/** Blocked senders: one list for every account. */
function BlockedTab({ onChanged }: { onChanged: () => void }) {
  const [entries, setEntries] = useState<BlockEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sender, setSender] = useState("");
  const [kind, setKind] = useState<BlockKind>("address");
  const [action, setAction] = useState<BlockAction>("junk");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const load = () => api.blocklist().then((r) => setEntries(r.entries), () => setError("Couldn't load the list."));
  useEffect(() => void load(), []);

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const r = await api.block({ sender: sender.trim(), kind, action, moveExisting: true });
      setNote(`Blocked ${r.entry.pattern}${r.moved ? `; moved ${r.moved} message${r.moved === 1 ? "" : "s"} to ${ACTION_LABEL[action]}` : ""}.`);
      setSender("");
      await load();
      onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't block that.");
    } finally {
      setBusy(false);
    }
  };
  const unblock = async (en: BlockEntry) => {
    await api.unblock(en.id).catch(() => setError("Couldn't unblock."));
    setNote(`Unblocked ${en.pattern}. Mail already moved stays in ${ACTION_LABEL[en.action]}.`);
    await load();
    onChanged();
  };

  return (
    <>
      <h2>Blocked senders</h2>
      <p className="muted">
        One list for every account. New mail from these senders skips your inbox and goes to the folder shown, and it's never sent to the AI.
        Block from a message with the <strong>Block sender</strong> button.
      </p>
      {entries === null ? (
        <p className="muted small">Loading…</p>
      ) : entries.length === 0 ? (
        <p className="muted small blocked-empty">Nobody blocked yet.</p>
      ) : (
        <ul className="account-list blocked-list">
          {entries.map((en) => (
            <li key={en.id}>
              <div className="grow minw0">
                <div className="ellipsis"><strong>{en.kind === "domain" ? `Everyone at ${en.pattern}` : en.pattern}</strong></div>
                <div className="muted small">
                  To {ACTION_LABEL[en.action]} · {en.hits ? `${en.hits} caught${en.lastHitAt ? `, last ${new Date(`${en.lastHitAt.replace(" ", "T")}Z`).toLocaleDateString(undefined, { day: "numeric", month: "short" })}` : ""}` : "nothing caught yet"}
                </div>
              </div>
              <button type="button" className="btn small" onClick={() => void unblock(en)}>Unblock</button>
            </li>
          ))}
        </ul>
      )}
      <h3>Block someone</h3>
      <form className="blocked-add" onSubmit={add}>
        <input aria-label="Address or domain" placeholder={kind === "domain" ? "example.com" : "someone@example.com"} value={sender} onChange={(e) => setSender(e.target.value)} />
        <select aria-label="What to block" value={kind} onChange={(e) => setKind(e.target.value as BlockKind)}>
          <option value="address">This address</option>
          <option value="domain">Whole domain</option>
        </select>
        <select aria-label="Where their mail goes" value={action} onChange={(e) => setAction(e.target.value as BlockAction)}>
          <option value="junk">To Junk</option>
          <option value="trash">To Trash</option>
          <option value="archive">Archive</option>
        </select>
        <button className="btn primary" disabled={!sender.trim() || busy}>{busy ? "Blocking…" : "Block"}</button>
      </form>
      <p className="muted small">Mail already in your inboxes from them is moved too.</p>
      {note && <p className="small">{note}</p>}
      {error && <div className="form-error">{error}</div>}
      <TrustedSection onChanged={onChanged} />
    </>
  );
}

/** Trusted senders: never marked spam. Added by "Not spam" in the reader, or here. */
function TrustedSection({ onChanged }: { onChanged: () => void }) {
  const [entries, setEntries] = useState<TrustedSender[] | null>(null);
  const [sender, setSender] = useState("");
  const [error, setError] = useState<string | null>(null);
  const load = () => api.trusted().then((r) => setEntries(r.entries), () => setError("Couldn't load trusted senders."));
  useEffect(() => void load(), []);
  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await api.addTrusted(sender.trim());
      setSender("");
      await load();
      onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't add that.");
    }
  };
  return (
    <section className="trusted-section">
      <h2>Trusted senders</h2>
      <p className="muted">The AI never marks mail from these senders as spam. Use <strong>Not spam</strong> on a message to add someone.</p>
      {entries === null ? (
        <p className="muted small">Loading…</p>
      ) : entries.length === 0 ? (
        <p className="muted small blocked-empty">Nobody trusted yet.</p>
      ) : (
        <ul className="account-list blocked-list">
          {entries.map((en) => (
            <li key={en.id}>
              <div className="grow minw0 ellipsis"><strong>{en.pattern}</strong></div>
              <button type="button" className="btn small" onClick={() => void api.removeTrusted(en.id).then(load, () => setError("Couldn't remove."))}>Remove</button>
            </li>
          ))}
        </ul>
      )}
      <form className="blocked-add" onSubmit={add}>
        <input aria-label="Trusted address" placeholder="someone@example.com" value={sender} onChange={(e) => setSender(e.target.value)} />
        <button className="btn" disabled={!sender.trim()}>Trust</button>
      </form>
      {error && <div className="form-error">{error}</div>}
    </section>
  );
}
