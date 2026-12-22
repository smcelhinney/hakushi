import { Hono } from "hono";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { tokenMatches } from "../auth.js";
import type { OAuthStore } from "../oauth/store.js";
import { resourceMetadataUrl, resourceUrl } from "../oauth/routes.js";
import { buildMcpServer, type McpDeps } from "../mcp/server.js";

/** POST /mcp: MCP over streamable HTTP, stateless. Auth: the MCP token (or the owner token) as a Bearer header. */
export function mcpRoutes(deps: McpDeps & { ownerToken: string; oauth?: OAuthStore }) {
  // deps.drafts (optional) enables create_draft
  // deps.cal (optional) enables list_events; with deps.calendars, create_event too
  const app = new Hono();
  app.options("/mcp", (c) =>
    c.body(null, 204, { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Authorization, Content-Type, Mcp-Session-Id, MCP-Protocol-Version", "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS" }),
  );
  app.all("/mcp", async (c) => {
    const header = c.req.header("authorization") ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    // Accepted: an OAuth access token (Claude.ai, ChatGPT), the MCP token (Claude Code), or the owner token.
    const oauthClient = token && deps.oauth ? deps.oauth.verifyAccessToken(token, resourceUrl(c)) : null;
    if (!token || !(oauthClient || deps.settings.checkToken(token) || tokenMatches(token, deps.ownerToken))) {
      // Tells MCP clients where to start OAuth (RFC 9728).
      return c.json({ error: "unauthorized" }, 401, {
        "WWW-Authenticate": `Bearer realm="hakushi", resource_metadata="${resourceMetadataUrl(c)}"`,
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Expose-Headers": "WWW-Authenticate",
      });
    }
    const label = oauthClient ? `oauth:${oauthClient.name ?? oauthClient.client_id.slice(0, 12)}` : c.req.header("user-agent")?.slice(0, 80);
    const server = buildMcpServer(deps, label);
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await server.connect(transport);
    return transport.handleRequest(c.req.raw);
  });
  return app;
}

/** Settings API for MCP (behind owner auth). */
export function mcpSettingsRoutes(settings: McpDeps["settings"], oauth?: OAuthStore) {
  const app = new Hono();
  const view = () => ({ hasToken: settings.hasToken(), allowWrites: settings.allowWrites(), log: settings.recent(50), clients: oauth?.listClients() ?? [] });
  app.delete("/settings/mcp/clients/:id", (c) => {
    oauth?.revokeClient(c.req.param("id"));
    return c.json(view());
  });
  app.get("/settings/mcp", (c) => c.json(view()));
  app.post("/settings/mcp/token", (c) => c.json({ token: settings.rotateToken(), ...view() }));
  app.delete("/settings/mcp/token", (c) => {
    settings.revokeToken();
    return c.json(view());
  });
  app.put("/settings/mcp", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { allowWrites?: unknown } | null;
    if (typeof body?.allowWrites !== "boolean") return c.json({ error: "allowWrites must be a boolean" }, 400);
    settings.setAllowWrites(body.allowWrites);
    return c.json(view());
  });
  return app;
}
