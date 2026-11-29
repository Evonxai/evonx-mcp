/**
 * A small client for the EvonX public API (https://api.evonx.ai/api/v1/public).
 * Every call is authenticated with a workspace API key (evx_…) and acts as the member who made it.
 */

export const DEFAULT_API_URL = "https://api.evonx.ai";

export class EvonxApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "EvonxApiError";
  }
}

type Envelope<T> = { success?: boolean; message?: string; data?: T; errors?: unknown };

export class EvonxClient {
  private readonly baseUrl: string;

  constructor(
    private readonly apiKey: string,
    baseUrl: string = DEFAULT_API_URL,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
  }

  me() {
    return this.request<Record<string, unknown>>("GET", "/me");
  }

  listTemplates(search?: string) {
    const query = search ? `?search=${encodeURIComponent(search)}` : "";
    return this.request<Record<string, unknown>>("GET", `/templates${query}`);
  }

  listGames(limit = 20) {
    return this.request<Record<string, unknown>>("GET", `/games?limit=${limit}`);
  }

  createGame(body: { prompt: string; name?: string; template?: string }) {
    return this.request<Record<string, unknown>>("POST", "/games", body);
  }

  getGame(gameId: string) {
    return this.request<Record<string, unknown>>("GET", `/games/${encodeURIComponent(gameId)}`);
  }

  getPlayUrl(gameId: string) {
    return this.request<Record<string, unknown>>("GET", `/games/${encodeURIComponent(gameId)}/play-url`);
  }

  getMessages(gameId: string, limit = 10) {
    return this.request<Record<string, unknown>>("GET", `/games/${encodeURIComponent(gameId)}/messages?limit=${limit}`);
  }

  sendMessage(gameId: string, message: string) {
    return this.request<Record<string, unknown>>("POST", `/games/${encodeURIComponent(gameId)}/messages`, { message });
  }

  publish(gameId: string) {
    return this.request<Record<string, unknown>>("POST", `/games/${encodeURIComponent(gameId)}/publish`);
  }

  private async request<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    const response = await this.fetchImpl(`${this.baseUrl}/api/v1/public${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        Accept: "application/json",
        "User-Agent": "evonx-mcp",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

    const text = await response.text();
    let envelope: Envelope<T> | undefined;
    try {
      envelope = text ? (JSON.parse(text) as Envelope<T>) : undefined;
    } catch {
      envelope = undefined;
    }

    if (!response.ok || envelope?.success === false) {
      const reason =
        envelope?.message ||
        (response.status === 401
          ? "The EvonX API key is missing or not valid. Create one at https://evonx.ai/settings?tab=api-keys."
          : response.status === 429
            ? "Too many requests: the EvonX API allows 60 calls a minute per key."
            : text.slice(0, 300) || response.statusText);
      throw new EvonxApiError(reason, response.status);
    }

    return (envelope?.data ?? (envelope as unknown)) as T;
  }
}
