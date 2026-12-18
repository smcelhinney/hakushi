// Known IMAP and SMTP settings, so the add-account form only needs email + password.
// Spacemail host taken from Spaceship's docs; confirm on first connect.
export const IMAP_PRESETS = {
  gmail: { host: "imap.gmail.com", port: 993, secure: true },
  icloud: { host: "imap.mail.me.com", port: 993, secure: true },
  fastmail: { host: "imap.fastmail.com", port: 993, secure: true },
  yahoo: { host: "imap.mail.yahoo.com", port: 993, secure: true },
  aol: { host: "imap.aol.com", port: 993, secure: true },
  spacemail: { host: "mail.spacemail.com", port: 993, secure: true },
} as const;

/** Outgoing mail. secure: false means STARTTLS on 587. */
export const SMTP_PRESETS = {
  gmail: { host: "smtp.gmail.com", port: 465, secure: true },
  icloud: { host: "smtp.mail.me.com", port: 587, secure: false },
  fastmail: { host: "smtp.fastmail.com", port: 465, secure: true },
  yahoo: { host: "smtp.mail.yahoo.com", port: 465, secure: true },
  aol: { host: "smtp.aol.com", port: 465, secure: true },
  spacemail: { host: "mail.spacemail.com", port: 465, secure: true },
} as const satisfies Record<keyof typeof IMAP_PRESETS, { host: string; port: number; secure: boolean }>;

export type ImapPreset = keyof typeof IMAP_PRESETS;
export const PRESET_NAMES = Object.keys(IMAP_PRESETS) as [ImapPreset, ...ImapPreset[]];

/**
 * Providers whose SMTP server files a copy in Sent itself, so we must not append another.
 * Gmail does; Yahoo and AOL (same platform) do too, going by user reports of duplicates in other clients.
 */
export function smtpSavesSent(smtpHost: string): boolean {
  return /(^|\.)(gmail|googlemail|yahoo|aol)\.com$/i.test(smtpHost);
}

/** Where to create an app password, keyed by a host pattern. Used in login-failure messages. */
const APP_PASSWORD_HINTS: Array<[RegExp, string]> = [
  [/gmail|googlemail/i, "Gmail needs an app password (turn on 2-Step Verification first)."],
  [/\.me\.com$|icloud/i, "iCloud needs an app-specific password from account.apple.com, and your @icloud.com address as the username."],
  [/fastmail/i, "Fastmail needs an app password (Settings → Privacy & Security → App passwords)."],
  [/yahoo/i, "Yahoo needs an app password (Account security → Generate app password)."],
  [/aol/i, "AOL needs an app password (Account security → Generate app password)."],
];

export function appPasswordHint(host: string): string | null {
  return APP_PASSWORD_HINTS.find(([re]) => re.test(host))?.[1] ?? null;
}
