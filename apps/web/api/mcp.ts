// Vercel function (Node): critiCal for an assistant (Claude), as a stateless MCP server.
//   POST with "Authorization: Bearer <agent token>" → JSON-RPC (initialize, tools/list, tools/call).
//   POST as the signed-in user {action: "create" | "revoke"} → a new token (shown once).
// The tools are in `src/agent.ts`; here only who asks, and loading and saving.
import { AgentError, afterChange, INSTRUCTIONS, overview, TOOLS } from "../src/agent.js";
import { applyWrites, diffData, loadData } from "../src/data.js";
import { refresh } from "../src/refresh.js";
import { limiter } from "./_lib/rate.js";
import { report } from "./_lib/report.js";
import {
  actAs,
  adminClient,
  authenticate,
  type Env,
  json,
  missing,
  readBody,
  readEnv,
} from "./_lib/server.js";
import { sha256 } from "./_lib/widget.js";

const PREFIX = "cc_";
const VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

/** Tool calls per person: a long conversation fits, a loop does not. */
export const calls = limiter(60, 2000);

export function POST(req: Request): Promise<Response> {
  return handle(req, readEnv());
}

/** No server-sent stream: every answer goes in its own response. */
export function GET(): Response {
  return new Response(null, { status: 405, headers: { Allow: "POST" } });
}

export async function handle(req: Request, env: Env, now = Date.now()): Promise<Response> {
  if (missing(env).length) return json({ error: "server_not_configured" }, 503);
  const token = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) return json({ error: "unauthorized" }, 401);
  return token.startsWith(PREFIX) ? rpc(req, env, token, now) : manage(req, env);
}

type Id = string | number | null;
const answer = (id: Id, result: object) => json({ jsonrpc: "2.0", id, result });
const failure = (id: Id, code: number, message: string) =>
  json({ jsonrpc: "2.0", id, error: { code, message } });
const said = (value: unknown, isError = false) => ({
  content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }],
  ...(isError && { isError }),
});

async function rpc(req: Request, env: Env, token: string, now: number): Promise<Response> {
  const { data: uid, error: lookup } = await adminClient(env).rpc("agent_user", {
    p_hash: await sha256(token),
  });
  // A failed lookup is our problem, not a bad token.
  if (lookup) {
    console.error(lookup);
    await report(env, lookup, "mcp");
    return json({ error: "mcp_failed" }, 500);
  }
  if (!uid) return json({ error: "unauthorized" }, 401);

  const body = await readBody(req);
  const id = (body.id ?? null) as Id;
  if (body.jsonrpc !== "2.0" || typeof body.method !== "string")
    return failure(id, -32600, "Invalid Request");
  // A notification has no id and gets no answer.
  if (body.id === undefined) return new Response(null, { status: 202 });
  const params = (body.params ?? {}) as Record<string, unknown>;
  switch (body.method) {
    case "initialize":
      return answer(id, {
        protocolVersion: VERSIONS.find((v) => v === params.protocolVersion) ?? VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: "critical", title: "critiCal", version: "1.0.0" },
        instructions: INSTRUCTIONS,
      });
    case "ping":
      return answer(id, {});
    case "tools/list":
      return answer(id, {
        tools: Object.entries(TOOLS).map(([name, t]) => ({
          name,
          description: t.description,
          inputSchema: t.inputSchema,
          annotations: { readOnlyHint: !t.change, openWorldHint: false },
        })),
      });
    case "tools/call": {
      const name = String(params.name);
      if (!Object.hasOwn(TOOLS, name)) return failure(id, -32602, `Unknown tool: ${name}`);
      if (!calls.take(uid as string, now))
        return answer(id, said("Demasiados pedidos seguidos: esperá un minuto.", true));
      const args = (params.arguments ?? {}) as Record<string, unknown>;
      return answer(id, await call(env, uid as string, name, args, now));
    }
    default:
      return failure(id, -32601, "Method not found");
  }
}

async function call(
  env: Env,
  uid: string,
  name: string,
  args: Record<string, unknown>,
  now: number,
) {
  let caller: Awaited<ReturnType<typeof actAs>> | undefined;
  try {
    caller = await actAs(env, uid);
    const loaded = await loadData(caller.user);
    // Same id seeds as the app, even before the user has a settings row.
    const owned = loaded.owner ? loaded : { ...loaded, owner: uid };
    // The plan as the app shows it on open.
    const before = refresh(owned, now);
    const change = TOOLS[name]?.change;
    if (!change) {
      const days = typeof args.dias === "number" ? args.dias : 7;
      return said(overview(before, now, Math.min(14, Math.max(1, Math.round(days)))));
    }
    const after = change(before, args, now);
    await applyWrites(caller.user, diffData(owned, after));
    return said(afterChange(before, after, now));
  } catch (e) {
    if (e instanceof AgentError) return said(e.message, true);
    console.error(e);
    await report(env, e, "mcp");
    return said("critiCal no respondió. Mirá resumen antes de repetir el cambio.", true);
  } finally {
    await caller?.release?.().catch(() => {});
  }
}

async function manage(req: Request, env: Env): Promise<Response> {
  const caller = await authenticate(req, env, []);
  if (caller instanceof Response) return caller;
  const { action } = await readBody(req);
  // A misspelled action must not rotate the token (and cut the assistant off).
  if (action !== "create" && action !== "revoke")
    return json({ ok: false, error: "bad_request" }, 400);
  const token = `${PREFIX}${Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url")}`;
  const { error } =
    action === "revoke"
      ? await caller.admin.rpc("revoke_agent_token", { p_user: caller.uid })
      : await caller.admin.rpc("set_agent_token", {
          p_user: caller.uid,
          p_hash: await sha256(token),
        });
  if (error) {
    await report(env, error, "mcp");
    return json({ ok: false, error: "mcp_failed" }, 500);
  }
  return json(action === "revoke" ? { ok: true } : { ok: true, token });
}
