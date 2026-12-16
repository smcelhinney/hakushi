import { makeClient, type ClientExtras } from "./client.js";

export type ImapCredentials = {
  host: string;
  port: number;
  secure: boolean;
  username: string;
  password: string;
};

export type ImapTestResult =
  | { ok: true; folders: string[] }
  | { ok: false; error: string };

export type ImapTester = (creds: ImapCredentials) => Promise<ImapTestResult>;

/** Log in, list folders, log out. Never throws. */
export const testImapConnection: ImapTester = (creds) => testImapWith(creds);

export async function testImapWith(creds: ImapCredentials, extras: ClientExtras = {}): Promise<ImapTestResult> {
  const client = makeClient(creds, extras);
  try {
    await client.connect();
    const list = await client.list();
    return { ok: true, folders: list.map((f) => f.path) };
  } catch (err) {
    return { ok: false, error: describeImapError(err, creds.host) };
  } finally {
    await client.logout().catch(() => client.close());
  }
}

export function describeImapError(err: unknown, host: string): string {
  const e = err as { authenticationFailed?: boolean; code?: string; message?: string };
  if (e?.authenticationFailed) {
    return /gmail|googlemail/i.test(host)
      ? "Login failed. Gmail needs an app password (turn on 2-Step Verification first)."
      : "Login failed. Check the username and password.";
  }
  if (e?.code === "ENOTFOUND") return "Server not found. Check the IMAP host.";
  if (e?.code === "ECONNREFUSED") return "Connection refused. Check the port and SSL setting.";
  if (e?.code === "ETIMEDOUT" || e?.code === "CONNECT_TIMEOUT") return "Timed out connecting to the server.";
  return e?.message ?? "Unknown IMAP error";
}
