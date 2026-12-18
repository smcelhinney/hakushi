import { describe, expect, it } from "vitest";
import { IMAP_PRESETS, SMTP_PRESETS, appPasswordHint, smtpSavesSent } from "../src/imap/presets.js";
import { describeImapError } from "../src/imap/test-connection.js";
import { describeSmtpError } from "../src/mail/send.js";

describe("provider presets", () => {
  it("has SMTP settings for every IMAP preset", () => {
    expect(Object.keys(SMTP_PRESETS).sort()).toEqual(Object.keys(IMAP_PRESETS).sort());
  });
  it("uses STARTTLS on 587 for iCloud and SSL on 465 elsewhere", () => {
    expect(SMTP_PRESETS.icloud).toEqual({ host: "smtp.mail.me.com", port: 587, secure: false });
    expect(SMTP_PRESETS.fastmail).toMatchObject({ port: 465, secure: true });
  });
  it("knows which servers file sent mail themselves", () => {
    for (const p of ["gmail", "yahoo", "aol"] as const) expect(smtpSavesSent(SMTP_PRESETS[p].host)).toBe(true);
    for (const p of ["icloud", "fastmail", "spacemail"] as const) expect(smtpSavesSent(SMTP_PRESETS[p].host)).toBe(false);
    expect(smtpSavesSent("smtp.example.com")).toBe(false);
  });
  it("gives an app-password hint for each app-password provider, on IMAP and SMTP hosts", () => {
    for (const p of ["gmail", "icloud", "fastmail", "yahoo", "aol"] as const) {
      expect(appPasswordHint(IMAP_PRESETS[p].host)).toMatch(/app(-specific)? password/);
      expect(appPasswordHint(SMTP_PRESETS[p].host)).toMatch(/app(-specific)? password/);
    }
    expect(appPasswordHint("mail.spacemail.com")).toBeNull();
  });
  it("puts the hint in login errors", () => {
    expect(describeImapError({ authenticationFailed: true }, "imap.mail.me.com")).toMatch(/^Login failed\. iCloud/);
    expect(describeSmtpError({ code: "EAUTH" }, "smtp.mail.yahoo.com")).toMatch(/Yahoo needs an app password/);
    expect(describeSmtpError({ code: "EAUTH" }, "smtp.example.com")).toBe("Sending failed: the mail server rejected the login.");
  });
});
