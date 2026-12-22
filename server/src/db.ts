import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

export type DB = Database.Database;

// Append-only list. Never edit a migration that has shipped; add a new one.
const MIGRATIONS: string[] = [
  `
  CREATE TABLE accounts (
    id            INTEGER PRIMARY KEY,
    name          TEXT NOT NULL,
    email         TEXT NOT NULL,
    imap_host     TEXT NOT NULL,
    imap_port     INTEGER NOT NULL,
    imap_secure   INTEGER NOT NULL DEFAULT 1,
    username      TEXT NOT NULL,
    password_enc  TEXT NOT NULL,
    colour        TEXT,
    created_at    TEXT NOT NULL DEFAULT (datetime('now')),
    last_sync_at  TEXT,
    last_error    TEXT
  );

  CREATE TABLE folders (
    id            INTEGER PRIMARY KEY,
    account_id    INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    path          TEXT NOT NULL,
    name          TEXT NOT NULL,
    special_use   TEXT,
    hidden        INTEGER NOT NULL DEFAULT 0,
    uidvalidity   TEXT,
    last_uid      INTEGER NOT NULL DEFAULT 0,
    highest_modseq TEXT,
    UNIQUE (account_id, path)
  );

  CREATE TABLE messages (
    id            INTEGER PRIMARY KEY,
    account_id    INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    folder_id     INTEGER NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
    uid           INTEGER NOT NULL,
    message_id    TEXT,
    thread_id     TEXT,
    from_name     TEXT,
    from_addr     TEXT,
    to_addrs      TEXT,
    subject       TEXT,
    date          TEXT,
    snippet       TEXT,
    seen          INTEGER NOT NULL DEFAULT 0,
    flagged       INTEGER NOT NULL DEFAULT 0,
    has_attachments INTEGER NOT NULL DEFAULT 0,
    list_unsubscribe TEXT,
    body_text     TEXT,
    body_html     TEXT,
    UNIQUE (folder_id, uid)
  );
  CREATE INDEX messages_unread ON messages (seen, date DESC);

  CREATE TABLE triage (
    message_id    INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    category      TEXT,
    is_spam       INTEGER,
    spam_prob     REAL,
    needs_reply   INTEGER,
    reply_prob    REAL,
    summary       TEXT,
    mentioned_date TEXT,
    models        TEXT,
    created_at    TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE cal_accounts (
    id            INTEGER PRIMARY KEY,
    name          TEXT NOT NULL,
    server_url    TEXT NOT NULL,
    username      TEXT NOT NULL,
    password_enc  TEXT NOT NULL,
    created_at    TEXT NOT NULL DEFAULT (datetime('now')),
    last_sync_at  TEXT,
    last_error    TEXT
  );

  CREATE TABLE calendars (
    id            INTEGER PRIMARY KEY,
    cal_account_id INTEGER NOT NULL REFERENCES cal_accounts(id) ON DELETE CASCADE,
    url           TEXT NOT NULL,
    name          TEXT NOT NULL,
    colour        TEXT,
    visible       INTEGER NOT NULL DEFAULT 1,
    ctag          TEXT,
    UNIQUE (cal_account_id, url)
  );

  CREATE TABLE events (
    id            INTEGER PRIMARY KEY,
    calendar_id   INTEGER NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
    uid           TEXT NOT NULL,
    etag          TEXT,
    start         TEXT NOT NULL,
    end           TEXT,
    all_day       INTEGER NOT NULL DEFAULT 0,
    title         TEXT,
    location      TEXT,
    rrule         TEXT,
    raw_ics       TEXT,
    UNIQUE (calendar_id, uid)
  );

  CREATE TABLE settings (
    key           TEXT PRIMARY KEY,
    value         TEXT NOT NULL
  );

  CREATE TABLE mcp_log (
    id            INTEGER PRIMARY KEY,
    at            TEXT NOT NULL DEFAULT (datetime('now')),
    client        TEXT,
    tool          TEXT NOT NULL,
    args          TEXT,
    ok            INTEGER NOT NULL
  );
  `,
  // 2: mail sync bookkeeping
  `
  ALTER TABLE folders ADD COLUMN total INTEGER;
  ALTER TABLE folders ADD COLUMN unseen INTEGER;
  ALTER TABLE folders ADD COLUMN synced_at TEXT;
  ALTER TABLE messages ADD COLUMN internal_date TEXT;
  ALTER TABLE messages ADD COLUMN text_part TEXT;
  ALTER TABLE messages ADD COLUMN html_part TEXT;
  ALTER TABLE messages ADD COLUMN preview TEXT;
  ALTER TABLE messages ADD COLUMN preview_fetched INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE messages ADD COLUMN body_fetched INTEGER NOT NULL DEFAULT 0;
  CREATE INDEX messages_folder_date ON messages (folder_id, date DESC);
  CREATE INDEX messages_preview_todo ON messages (preview_fetched, seen, date DESC);
  `,
  // 3: better HTML-to-text; regenerate previews
  `UPDATE messages SET preview_fetched = 0;`,
  // 4: bigger HTML previews; refetch the empty ones
  `UPDATE messages SET preview_fetched = 0 WHERE snippet IS NULL OR snippet = '';`,
  // 6: calendars store raw iCalendar objects; occurrences are expanded at query time
  `
  CREATE TABLE cal_objects (
    id          INTEGER PRIMARY KEY,
    calendar_id INTEGER NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
    url         TEXT NOT NULL,
    etag        TEXT,
    uid         TEXT,
    ics         TEXT NOT NULL,
    first_start TEXT,
    last_end    TEXT,
    UNIQUE (calendar_id, url)
  );
  CREATE INDEX cal_objects_range ON cal_objects (calendar_id, first_start, last_end);
  ALTER TABLE cal_accounts ADD COLUMN preset TEXT;
  `,
  // 7: OAuth for MCP clients (Claude.ai, ChatGPT). Tokens and codes stored as SHA-256 hashes.
  `
  CREATE TABLE oauth_clients (
    client_id     TEXT PRIMARY KEY,
    secret_hash   TEXT,
    name          TEXT,
    redirect_uris TEXT NOT NULL,
    created_at    TEXT NOT NULL DEFAULT (datetime('now')),
    last_used_at  TEXT
  );
  CREATE TABLE oauth_codes (
    code_hash      TEXT PRIMARY KEY,
    client_id      TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
    redirect_uri   TEXT NOT NULL,
    code_challenge TEXT NOT NULL,
    scope          TEXT,
    resource       TEXT,
    expires_at     INTEGER NOT NULL
  );
  CREATE TABLE oauth_tokens (
    token_hash  TEXT PRIMARY KEY,
    kind        TEXT NOT NULL CHECK (kind IN ('access', 'refresh')),
    client_id   TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
    scope       TEXT,
    resource    TEXT,
    expires_at  INTEGER NOT NULL,
    revoked     INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX oauth_tokens_client ON oauth_tokens (client_id);
  `,
  // 8: sending mail. SMTP uses the same username/password as IMAP.
  `
  ALTER TABLE accounts ADD COLUMN smtp_host TEXT;
  ALTER TABLE accounts ADD COLUMN smtp_port INTEGER;
  ALTER TABLE accounts ADD COLUMN smtp_secure INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE accounts ADD COLUMN from_name TEXT;
  UPDATE accounts SET smtp_host = 'smtp.gmail.com', smtp_port = 465, smtp_secure = 1 WHERE imap_host = 'imap.gmail.com';
  UPDATE accounts SET smtp_host = 'mail.spacemail.com', smtp_port = 465, smtp_secure = 1 WHERE imap_host = 'mail.spacemail.com';
  ALTER TABLE messages ADD COLUMN cc_addrs TEXT;
  ALTER TABLE messages ADD COLUMN reply_to TEXT;
  ALTER TABLE messages ADD COLUMN references_hdr TEXT;
  `,
  // 9: RFC 8058 one-click unsubscribe marker
  `ALTER TABLE messages ADD COLUMN list_unsubscribe_post TEXT;`,
  // 10: remember unsubscribes per sender address
  `
  CREATE TABLE unsubscribes (
    sender   TEXT PRIMARY KEY,           -- lower-cased From address of the list
    method   TEXT NOT NULL,              -- one-click | web | email
    status   TEXT NOT NULL,              -- done | requested
    at       TEXT NOT NULL DEFAULT (datetime('now'))
  );
  `,
  // 11: local-first drafts. The UI reads/writes these instantly; a background queue mirrors them to IMAP Drafts.
  `
  CREATE TABLE local_drafts (
    id                  INTEGER PRIMARY KEY,
    account_id          INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    to_json             TEXT NOT NULL DEFAULT '[]',
    cc_json             TEXT NOT NULL DEFAULT '[]',
    bcc_json            TEXT NOT NULL DEFAULT '[]',
    subject             TEXT NOT NULL DEFAULT '',
    body                TEXT NOT NULL DEFAULT '',
    in_reply_to         TEXT,
    references_json     TEXT NOT NULL DEFAULT '[]',
    reply_to_message_id INTEGER,
    remote_message_id   INTEGER,              -- messages.id of the copy in the account's Drafts folder
    loaded              INTEGER NOT NULL DEFAULT 1, -- 0 = found on the server, body not fetched yet
    sync_status         TEXT NOT NULL DEFAULT 'pending', -- pending | synced | error | deleting
    sync_error          TEXT,
    version             INTEGER NOT NULL DEFAULT 1,
    created_at          TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at          TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX local_drafts_remote ON local_drafts (remote_message_id);
  `,
  // 12: attachment list per message (from BODYSTRUCTURE), recorded when the body is fetched. NULL = not looked at yet.
  `
  ALTER TABLE messages ADD COLUMN attachments_json TEXT;
  `,
  // 13: blocked senders (one list for every account). messages.blocked hides matching inbox mail until it's moved.
  `
  CREATE TABLE blocked_senders (
    id          INTEGER PRIMARY KEY,
    pattern     TEXT NOT NULL UNIQUE,     -- a normalised address, or a domain
    kind        TEXT NOT NULL,            -- address | domain
    action      TEXT NOT NULL,            -- junk | trash | archive
    hits        INTEGER NOT NULL DEFAULT 0,
    last_hit_at TEXT,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
  );
  ALTER TABLE messages ADD COLUMN blocked INTEGER NOT NULL DEFAULT 0;
  `,
  // 14: trusted senders: never marked spam by AI triage ("Not spam" in the reader).
  `
  CREATE TABLE trusted_senders (
    id         INTEGER PRIMARY KEY,
    pattern    TEXT NOT NULL UNIQUE,   -- a normalised address
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  `,
  // 15: Bcc on your own sent mail. SMTP never puts Bcc in the delivered headers, so Gmail's own Sent copy lacks it:
  // sent_bcc remembers it per Message-ID. messages.bcc_addrs holds a Bcc header found in a Sent copy (ours, or another client's).
  `
  ALTER TABLE messages ADD COLUMN bcc_addrs TEXT;
  CREATE TABLE sent_bcc (
    account_id  INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    message_id  TEXT NOT NULL,            -- the Message-ID we generated, <...>
    bcc         TEXT NOT NULL,            -- "Name <a@b>, c@d", like messages.cc_addrs
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (account_id, message_id)
  );
  `,
  // 16: when we last emailed an event's invitation to someone (the event itself only holds their reply).
  `
  CREATE TABLE event_invites (
    uid      TEXT NOT NULL,             -- the event's UID
    email    TEXT NOT NULL,             -- lower case
    sent_at  TEXT NOT NULL,             -- ISO UTC
    PRIMARY KEY (uid, email)
  );
  `,
];

export function migrate(db: DB): void {
  const current = db.pragma("user_version", { simple: true }) as number;
  for (let v = current; v < MIGRATIONS.length; v++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[v]!);
      db.pragma(`user_version = ${v + 1}`);
    })();
  }
}

export function openDb(path: string): DB {
  const db = new Database(path);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  migrate(db);
  return db;
}

export function openDataDb(dataDir: string): DB {
  mkdirSync(dataDir, { recursive: true });
  return openDb(join(dataDir, "inbox.db"));
}
