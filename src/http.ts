/**
 * The EvonX MCP server over Streamable HTTP, for clients that cannot run a local command.
 *
 *   evonx-mcp --http            POST http://127.0.0.1:8096/mcp
 *
 * It is stateless: every POST carries its own credential and gets its own server and API client, so two callers
 * never share anything. The credential is a bearer, either a workspace API key (evx_…) or an access token the
 * client got by signing in with EvonX (OAuth, evxat_…). It is checked against the EvonX API before a request is
 * served, so a missing, expired or revoked one is an HTTP 401, which is what makes a client sign in or refresh.
 * No session, no server-sent stream: every tool answers at once and a build is polled.
 */
import { createHash } from "node:crypto";
import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { DEFAULT_API_URL, EvonxApiError, EvonxClient } from "./api.js";
import { createServer, VERSION } from "./server.js";

export const DEFAULT_HTTP_PORT = 8096;
const DOCS_URL = "https://evonx.ai/docs/integrations/mcp-server";
const KEYS_URL = "https://evonx.ai/settings?tab=api-keys";

/** The one scope a sign-in grants: the same nine tools an API key opens. */
export const OAUTH_SCOPE = "games";

/** A request body past this is refused: the longest prompt is 8,000 characters. */
const MAX_BODY_BYTES = 256 * 1024;
/** How long a credential the API accepted is trusted before it is asked again (a revoked one stops within this). */
const VALID_FOR_MS = 60_000;
/** How long a credential the API refused is remembered, so a caller retrying it does not reach the API each time. */
const REFUSED_FOR_MS = 30_000;
/** Requests a minute one credential may make here. The API holds its own, lower limit on what reaches it. */
const PER_CREDENTIAL_PER_MINUTE = 120;
/**
 * Requests a minute one address may make with no credential, a refused one or one not seen before. A client's own
 * servers stand behind a few addresses (every Claude connector calls from Anthropic's range), so a caller whose
 * credential is already known to be good is never counted or stopped by it.
 */
const FAILED_PER_ADDRESS_PER_MINUTE = 60;

const CREDENTIAL = /^evx(at)?_[A-Za-z0-9_-]{20,200}$/;

export type HttpServerOptions = {
  port?: number;
  /** The address to listen on. 127.0.0.1 unless told otherwise. */
  host?: string;
  /** The EvonX API. */
  apiUrl?: string;
  /** How clients reach this server, e.g. https://mcp.evonx.ai. Named in the sign-in metadata. */
  publicUrl?: string;
  /** The EvonX authorization server, e.g. https://api.evonx.ai. Left out, only API keys are advertised. */
  oauthIssuer?: string;
  /** Read the caller's address from the proxy's headers (CF-Connecting-IP, X-Real-IP). Only behind our own proxy. */
  trustProxy?: boolean;
  /** Host names this server answers to. Empty = any. */
  allowedHosts?: string[];
  fetchImpl?: typeof fetch;
  log?: (line: string) => void;
};

export type RunningHttpServer = { server: Server; url: string; close: () => Promise<void> };

type Verdict = { status: "valid" } | { status: "refused" } | { status: "busy"; retryAfter: number } | { status: "unavailable" };

/** A fixed window counter per key, swept as it goes. */
class Limiter {
  private readonly windows = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly limit: number,
    private readonly windowMs = 60_000,
  ) {}

  /** Seconds to wait when the key is over its limit, else 0. */
  retryAfter(key: string, now = Date.now()): number {
    const window = this.windows.get(key);
    if (!window || window.resetAt <= now) return 0;
    return window.count >= this.limit ? Math.ceil((window.resetAt - now) / 1000) : 0;
  }

  hit(key: string, now = Date.now()): void {
    const window = this.windows.get(key);
    if (!window || window.resetAt <= now) {
      if (this.windows.size > 50_000) this.sweep(now);
      this.windows.set(key, { count: 1, resetAt: now + this.windowMs });
    } else {
      window.count += 1;
    }
  }

  private sweep(now: number): void {
    for (const [key, window] of this.windows) if (window.resetAt <= now) this.windows.delete(key);
  }
}

/** Asks the API whether a credential is good and remembers the answer for a short while. Never keeps the credential. */
class CredentialCheck {
  private readonly known = new Map<string, { valid: boolean; until: number }>();
  private readonly asking = new Map<string, Promise<Verdict>>();

  constructor(
    private readonly apiUrl: string,
    private readonly fetchImpl: typeof fetch,
    private readonly userAgent: string,
  ) {}

  /** What is remembered of a credential, without asking: true (good), false (refused) or undefined (not known). */
  remembered(credential: string): boolean | undefined {
    const known = this.known.get(fingerprint(credential));
    return known && known.until > Date.now() ? known.valid : undefined;
  }

  async check(credential: string): Promise<Verdict> {
    const print = fingerprint(credential);
    const now = Date.now();
    const known = this.known.get(print);
    if (known && known.until > now) return known.valid ? { status: "valid" } : { status: "refused" };

    let asking = this.asking.get(print);
    if (!asking) {
      asking = this.ask(credential, print).finally(() => this.asking.delete(print));
      this.asking.set(print, asking);
    }
    return asking;
  }

  private async ask(credential: string, print: string): Promise<Verdict> {
    try {
      const session = await new EvonxClient(credential, this.apiUrl, this.fetchImpl, this.userAgent).session();
      const left = typeof session?.expiresInSeconds === "number" ? session.expiresInSeconds * 1000 : VALID_FOR_MS;
      this.remember(print, true, Math.max(0, Math.min(VALID_FOR_MS, left)));
      return { status: "valid" };
    } catch (error) {
      const status = error instanceof EvonxApiError ? error.status : 0;
      if (status === 401 || status === 403) {
        this.remember(print, false, REFUSED_FOR_MS);
        return { status: "refused" };
      }
      if (status === 429) return { status: "busy", retryAfter: 30 };
      return { status: "unavailable" };
    }
  }

  private remember(print: string, valid: boolean, forMs: number): void {
    if (this.known.size > 50_000) {
      const now = Date.now();
      for (const [key, entry] of this.known) if (entry.until <= now) this.known.delete(key);
    }
    this.known.set(print, { valid, until: Date.now() + forMs });
  }
}

/** What stands for a credential in memory and in the log: never the credential itself. */
function fingerprint(credential: string): string {
  return createHash("sha256").update(credential).digest("hex").slice(0, 16);
}

function readCredential(req: IncomingMessage): string | null {
  const header = req.headers.authorization;
  if (typeof header === "string" && /^bearer /i.test(header)) return header.slice(7).trim();
  const apiKey = req.headers["x-api-key"];
  return typeof apiKey === "string" && apiKey.trim() ? apiKey.trim() : null;
}

function isLoopback(host: string): boolean {
  return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
}

function hostName(value: string | undefined): string {
  if (!value) return "";
  const host = value.trim().toLowerCase();
  if (host.startsWith("[")) return host.slice(0, host.indexOf("]") + 1);
  return host.split(":")[0];
}

async function readBody(req: IncomingMessage): Promise<Buffer | "too_large"> {
  const declared = Number(req.headers["content-length"]);
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return "too_large";
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) return "too_large";
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

/** What a request asked for, for the log: the method, and the tool of a call. */
function describe(body: unknown): string {
  if (Array.isArray(body)) return `batch(${body.length})`;
  if (!body || typeof body !== "object") return "-";
  const message = body as { method?: unknown; params?: { name?: unknown } };
  if (typeof message.method !== "string") return "-";
  return message.method === "tools/call" && typeof message.params?.name === "string"
    ? `tools/call:${message.params.name}`
    : message.method;
}

export async function startHttpServer(options: HttpServerOptions = {}): Promise<RunningHttpServer> {
  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? DEFAULT_HTTP_PORT;
  const apiUrl = (options.apiUrl ?? DEFAULT_API_URL).replace(/\/+$/, "");
  const fetchImpl = options.fetchImpl ?? fetch;
  const log = options.log ?? ((line: string) => console.error(line));
  const allowedHosts = (options.allowedHosts ?? []).map((h) => h.toLowerCase()).filter(Boolean);
  const oauthIssuer = options.oauthIssuer?.replace(/\/+$/, "") || null;
  const userAgent = `evonx-mcp/${VERSION} (remote)`;

  const credentials = new CredentialCheck(apiUrl, fetchImpl, userAgent);
  const perCredential = new Limiter(PER_CREDENTIAL_PER_MINUTE);
  const failedPerAddress = new Limiter(FAILED_PER_ADDRESS_PER_MINUTE);

  let publicUrl = options.publicUrl?.replace(/\/+$/, "") ?? "";

  const addressOf = (req: IncomingMessage): string => {
    if (options.trustProxy) {
      const forwarded = req.headers["cf-connecting-ip"] ?? req.headers["x-real-ip"];
      if (typeof forwarded === "string" && forwarded.trim()) return forwarded.trim();
    }
    return req.socket.remoteAddress ?? "unknown";
  };

  const json = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
    res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers });
    res.end(JSON.stringify(body));
  };

  const refuse = (res: ServerResponse, status: number, message: string, headers: Record<string, string> = {}) =>
    json(res, status, { jsonrpc: "2.0", error: { code: -32000, message }, id: null }, headers);

  /** The 401 that tells a client how to get in: with a key, and by signing in where that is on. */
  const challenge = (res: ServerResponse, error: string | null) => {
    const parts = ['Bearer realm="EvonX MCP"'];
    if (error) parts.push('error="invalid_token"', `error_description="${error}"`);
    if (oauthIssuer) parts.push(`resource_metadata="${publicUrl}/.well-known/oauth-protected-resource"`, `scope="${OAUTH_SCOPE}"`);
    refuse(
      res,
      401,
      error ??
        `Send an EvonX API key as 'Authorization: Bearer evx_…' (create one at ${KEYS_URL})` +
          (oauthIssuer ? ", or sign in with your EvonX account." : "."),
      { "WWW-Authenticate": parts.join(", ") },
    );
  };

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<string> => {
    const path = new URL(req.url ?? "/", "http://localhost").pathname.replace(/\/+$/, "") || "/";
    const requestHost = hostName(req.headers.host);

    // Asked by the container of itself, by address: before the host names are held.
    if (req.method === "GET" && path === "/healthz") {
      json(res, 200, { ok: true, version: VERSION });
      return "-";
    }

    if (allowedHosts.length > 0 && !allowedHosts.includes(requestHost)) {
      refuse(res, 403, "This host is not served here.");
      return "-";
    }

    // A browser page reaches a local server by its address alone; one from another site has no business here.
    // A public server holds no ambient credential (no cookie), so any origin may call it with its own bearer.
    const origin = req.headers.origin;
    if (isLoopback(host) && typeof origin === "string" && origin !== "null") {
      let originHost = "";
      try {
        originHost = new URL(origin).hostname;
      } catch {
        originHost = "";
      }
      if (!isLoopback(originHost)) {
        refuse(res, 403, "This origin may not call a local EvonX MCP server.");
        return "-";
      }
    }

    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Expose-Headers", "WWW-Authenticate, Mcp-Session-Id");
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
        "Access-Control-Allow-Headers":
          "Authorization, Content-Type, Accept, X-Api-Key, Mcp-Protocol-Version, Mcp-Session-Id, Last-Event-ID",
        "Access-Control-Max-Age": "86400",
      });
      res.end();
      return "-";
    }

    if (req.method === "GET" && path === "/") {
      json(res, 200, { name: "EvonX MCP server", version: VERSION, endpoint: `${publicUrl}/mcp`, docs: DOCS_URL });
      return "-";
    }

    if (
      req.method === "GET" &&
      (path === "/.well-known/oauth-protected-resource" || path === "/.well-known/oauth-protected-resource/mcp")
    ) {
      if (!oauthIssuer) {
        refuse(res, 404, "Not found.");
        return "-";
      }
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "public, max-age=300" });
      res.end(
        JSON.stringify({
          resource: `${publicUrl}/mcp`,
          authorization_servers: [oauthIssuer],
          scopes_supported: [OAUTH_SCOPE],
          bearer_methods_supported: ["header"],
          resource_name: "EvonX",
          resource_documentation: DOCS_URL,
        }),
      );
      return "-";
    }

    if (path !== "/mcp") {
      refuse(res, 404, "Not found. The MCP endpoint is POST /mcp.");
      return "-";
    }

    if (req.method !== "POST") {
      // No stream to open and no session to end: this server only answers requests.
      refuse(res, 405, "Method not allowed. Send MCP requests as POST.", { Allow: "POST, OPTIONS" });
      return "-";
    }

    const address = addressOf(req);
    /** Counts a request that came with nothing good; true when the address has used up its minute. */
    const tooManyFailures = (): boolean => {
      const wait = failedPerAddress.retryAfter(address);
      if (wait > 0) {
        refuse(res, 429, "Too many requests without a valid credential. Try again shortly.", { "Retry-After": String(wait) });
        return true;
      }
      failedPerAddress.hit(address);
      return false;
    };

    const credential = readCredential(req);
    if (!credential) {
      if (!tooManyFailures()) challenge(res, null);
      return "-";
    }
    if (!CREDENTIAL.test(credential)) {
      if (!tooManyFailures()) challenge(res, "The credential is not an EvonX API key or access token.");
      return "-";
    }

    const remembered = credentials.remembered(credential);
    if (remembered === false) {
      if (!tooManyFailures()) challenge(res, "The credential is not valid, has expired or was revoked.");
      return "-";
    }
    // A credential not seen before costs the API a question: an address that keeps failing does not get to ask.
    if (remembered === undefined) {
      const wait = failedPerAddress.retryAfter(address);
      if (wait > 0) {
        refuse(res, 429, "Too many requests without a valid credential. Try again shortly.", { "Retry-After": String(wait) });
        return "-";
      }
    }

    const print = fingerprint(credential);
    const slowDown = perCredential.retryAfter(print);
    if (slowDown > 0) {
      refuse(res, 429, "Too many requests. Try again shortly.", { "Retry-After": String(slowDown) });
      return "-";
    }
    perCredential.hit(print);

    const verdict = await credentials.check(credential);
    if (verdict.status === "refused") {
      failedPerAddress.hit(address);
      challenge(res, "The credential is not valid, has expired or was revoked.");
      return "-";
    }
    if (verdict.status === "busy") {
      refuse(res, 429, "Too many requests: the EvonX API allows 60 calls a minute per credential.", {
        "Retry-After": String(verdict.retryAfter),
      });
      return "-";
    }
    if (verdict.status === "unavailable") {
      refuse(res, 503, "EvonX is not reachable right now. Try again in a moment.", { "Retry-After": "10" });
      return "-";
    }

    const raw = await readBody(req);
    if (raw === "too_large") {
      refuse(res, 413, `The request is larger than ${MAX_BODY_BYTES / 1024} KB.`, { Connection: "close" });
      return "-";
    }
    let body: unknown;
    try {
      body = JSON.parse(raw.toString("utf8"));
    } catch {
      json(res, 400, { jsonrpc: "2.0", error: { code: -32700, message: "Parse error: the body is not JSON." }, id: null });
      return "-";
    }

    // One server and one API client per request, made from this request's credential and dropped with it.
    const server = createServer(new EvonxClient(credential, apiUrl, fetchImpl, userAgent));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      void transport.close().catch(() => undefined);
      void server.close().catch(() => undefined);
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
    return `${describe(body)} cred=${print}`;
  };

  const server = createHttpServer((req, res) => {
    const started = Date.now();
    let note = "-";
    res.on("finish", () => {
      const path = (req.url ?? "/").split("?")[0];
      if (path !== "/healthz") log(`[evonx-mcp] ${req.method} ${path} ${res.statusCode} ${Date.now() - started}ms ip=${addressOf(req)} ${note}`);
    });
    handle(req, res).then(
      (described) => {
        note = described;
      },
      (error) => {
        log(`[evonx-mcp] request failed: ${error instanceof Error ? error.message : String(error)}`);
        if (!res.headersSent) refuse(res, 500, "The request could not be handled.");
        else res.end();
      },
    );
  });
  server.requestTimeout = 90_000;
  server.headersTimeout = 15_000;
  server.keepAliveTimeout = 65_000;

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });

  const bound = server.address();
  const boundPort = typeof bound === "object" && bound ? bound.port : port;
  const url = `http://${host.includes(":") ? `[${host}]` : host}:${boundPort}`;
  if (!publicUrl) publicUrl = `http://${isLoopback(host) ? "localhost" : host}:${boundPort}`;

  return {
    server,
    url,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeIdleConnections();
      }),
  };
}
