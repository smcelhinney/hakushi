// Known IMAP settings, so the add-account form only needs email + password.
// Spacemail host taken from Spaceship's docs; confirm on first connect.
export const IMAP_PRESETS = {
  gmail: { host: "imap.gmail.com", port: 993, secure: true },
  spacemail: { host: "mail.spacemail.com", port: 993, secure: true },
} as const;

/** Outgoing mail. Gmail saves sent mail to "Sent Mail" itself; others need an IMAP copy. */
export const SMTP_PRESETS = {
  gmail: { host: "smtp.gmail.com", port: 465, secure: true },
  spacemail: { host: "mail.spacemail.com", port: 465, secure: true },
} as const;

export type ImapPreset = keyof typeof IMAP_PRESETS;
