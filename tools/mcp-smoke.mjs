// Read-only smoke test of the live MCP endpoint: node tools/mcp-smoke.mjs <url> <token> [query]
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
const [url, token, query = "invoice"] = process.argv.slice(2);
const client = new Client({ name: "smoke", version: "1" });
await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
const call = async (name, args = {}) => JSON.parse((await client.callTool({ name, arguments: args })).content[0].text);
console.log("tools:", (await client.listTools()).tools.map((t) => t.name).join(", "));
console.log("accounts:", (await call("list_accounts")).map((a) => `${a.email} unread=${a.unread} ${a.sync}`).join(" | "));
const ov = await call("inbox_overview");
console.log("overview:", JSON.stringify(ov.unread_by_category), "needs_reply:", ov.needs_reply.length, "upcoming:", ov.upcoming_dates.length);
let t = Date.now();
const s = await call("search_mail", { query, limit: 3 });
console.log(`search "${query}": ${s.count} results in ${Date.now() - t}ms`, s.errors ? JSON.stringify(s.errors) : "");
for (const m of s.messages) console.log("  -", m.date?.slice(0, 10), "|", m.account.slice(0, 30), "|", (m.subject ?? "").slice(0, 50));
if (s.messages[0]) {
  t = Date.now();
  const m = await call("get_message", { id: s.messages[0].id, max_chars: 500 });
  console.log(`get_message ${m.id}: body ${m.body.length} chars in ${Date.now() - t}ms; note present: ${!!m.note}`);
}
const w = await client.callTool({ name: "archive", arguments: { id: 1 } });
console.log("archive (should be blocked):", w.isError ? "blocked ✓" : "NOT BLOCKED ✗");
await client.close();
