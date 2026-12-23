/**
 * A small client for the EvonX public API (https://api.evonx.ai/api/v1/public).
 * Every call carries a credential as a bearer: a workspace API key (evx_…), or an access token a client got by
 * signing in with EvonX (OAuth). Either acts as the member it belongs to.
 */

export const DEFAULT_API_URL = "https://api.evonx.ai";

/** How long one API call may take. Every call answers at once: a build runs in the background and is polled. */
const REQUEST_TIMEOUT_MS = 60_000;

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
    private readonly userAgent: string = "evonx-mcp",
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
  }

  me() {
    return this.request<Record<string, unknown>>("GET", "/me");
  }

  /** Whether the credential is valid, and for how long: what the HTTP transport checks before it serves a request. */
  session() {
    return this.request<{ kind?: string; expiresInSeconds?: number | null }>("GET", "/session");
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

  /** Answers the question card the agent left open: an option a question, the owner's own words, or a skip. */
  answerQuestion(
    gameId: string,
    cardId: string,
    body: { answers?: { questionId: string; optionId?: string; text?: string }[]; skip?: boolean },
  ) {
    return this.request<Record<string, unknown>>(
      "POST",
      `/games/${encodeURIComponent(gameId)}/questions/${encodeURIComponent(cardId)}/answer`,
      body,
    );
  }

  publish(gameId: string) {
    return this.request<Record<string, unknown>>("POST", `/games/${encodeURIComponent(gameId)}/publish`);
  }

  private async request<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}/api/v1/public${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          Accept: "application/json",
          "User-Agent": this.userAgent,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      const timedOut = error instanceof Error && error.name === "TimeoutError";
      throw new EvonxApiError(
        timedOut ? "The EvonX API did not answer in time. Try again in a moment." : "The EvonX API could not be reached. Try again in a moment.",
        timedOut ? 504 : 503,
      );
    }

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
