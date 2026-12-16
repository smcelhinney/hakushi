import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { DB } from "../db.js";

const sha = (s: string) => createHash("sha256").update(s).digest();

/** MCP access: a separate token (stored as a hash) and whether write tools are allowed. */
export class McpSettings {
  constructor(private db: DB) {}

  private get(key: string) {
    return (this.db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined)?.value;
  }
  private set(key: string, value: string) {
    this.db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(key, value);
  }

  hasToken() {
    return !!this.get("mcp.token_sha256");
  }

  /** Create (or replace) the MCP token. The plain token is returned once and never stored. */
  rotateToken(): string {
    const token = `uim_${randomBytes(24).toString("base64url")}`;
    this.set("mcp.token_sha256", sha(token).toString("hex"));
    return token;
  }

  revokeToken() {
    this.db.prepare("DELETE FROM settings WHERE key = 'mcp.token_sha256'").run();
  }

  checkToken(candidate: string): boolean {
    const stored = this.get("mcp.token_sha256");
    return !!stored && !!candidate && timingSafeEqual(sha(candidate), Buffer.from(stored, "hex"));
  }

  allowWrites(): boolean {
    return this.get("mcp.allow_writes") === "1";
  }
  setAllowWrites(v: boolean) {
    this.set("mcp.allow_writes", v ? "1" : "0");
  }

  log(tool: string, args: unknown, ok: boolean, client?: string) {
    // Belt and braces: never store anything that looks like credentials.
    const text = JSON.stringify(args ?? {});
    if (/authorization|bearer\s|cookie|requestInfo/i.test(text)) args = { redacted: true };
    this.db
      .prepare("INSERT INTO mcp_log (client, tool, args, ok) VALUES (?, ?, ?, ?)")
      .run(client ?? null, tool, JSON.stringify(args ?? {}).slice(0, 500), ok ? 1 : 0);
    this.db.prepare("DELETE FROM mcp_log WHERE id <= (SELECT max(id) - 1000 FROM mcp_log)").run();
  }

  recent(limit = 50) {
    return this.db.prepare("SELECT at, client, tool, args, ok FROM mcp_log ORDER BY id DESC LIMIT ?").all(limit) as Array<{
      at: string;
      client: string | null;
      tool: string;
      args: string;
      ok: number;
    }>;
  }
}
