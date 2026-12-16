import { ImapFlow, type ImapFlowOptions } from "imapflow";
import type { ImapCredentials } from "./test-connection.js";

/** Extra options merged into every client. Tests use this to accept a self-signed local server. */
export type ClientExtras = Partial<ImapFlowOptions>;

export function makeClient(creds: ImapCredentials, extras: ClientExtras = {}): ImapFlow {
  const client = new ImapFlow({
    host: creds.host,
    port: creds.port,
    secure: creds.secure,
    auth: { user: creds.username, pass: creds.password },
    logger: false,
    connectionTimeout: 15_000,
    ...extras,
  });
  // Without a listener, a socket error would crash the process. Callers add their own too.
  client.on("error", () => {});
  return client;
}
