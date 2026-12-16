// Minimal client for TypeSafe's Jev decision model: POST https://api.typesafe.ai/v1/systemone
// Docs: https://docs.typesafe.ai/api/system-one

export const JEV_MODEL = "jev-1.14.0"; // pinned; the jev-latest alias moves with new releases
const ENDPOINT = "https://api.typesafe.ai/v1/systemone";

export type NoulQuestion = { type: "noul"; instructions: string; criteria?: { true: string; false: string } };
export type ChoiceQuestion = { type: "choice"; instructions: string; criteria: Record<string, string | null> };
export type Question = NoulQuestion | ChoiceQuestion;

export type NoulAnswer = { type: "noul"; noul: number };
export type ChoiceAnswer = { type: "choice"; choice: string; confidence: number; probabilities: Record<string, number> };
export type Answer = NoulAnswer | ChoiceAnswer;

export type JevResponse = { model: string; answers: Record<string, Answer>; usage: { input_tokens: number; output_tokens: number } };

export class JevError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

type FetchLike = typeof fetch;

export class JevClient {
  constructor(
    private apiKey: string,
    private opts: { fetch?: FetchLike; maxRetries?: number; timeoutMs?: number } = {},
  ) {}

  async decide(state: string | Record<string, unknown>, questions: Record<string, Question>): Promise<JevResponse> {
    const f = this.opts.fetch ?? fetch;
    const maxRetries = this.opts.maxRetries ?? 3;
    for (let attempt = 0; ; attempt++) {
      const res = await f(ENDPOINT, {
        method: "POST",
        headers: { authorization: `Bearer ${this.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({ model: JEV_MODEL, state, questions }),
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? 20_000),
      });
      if (res.ok) return (await res.json()) as JevResponse;
      const retryable = res.status === 429 || res.status === 529 || res.status >= 500;
      if (retryable && attempt < maxRetries) {
        const after = Number(res.headers.get("retry-after"));
        await new Promise((r) => setTimeout(r, Number.isFinite(after) && after > 0 ? after * 1000 : 500 * 2 ** attempt));
        continue;
      }
      const body = (await res.json().catch(() => null)) as { detail?: unknown } | null;
      const detail = typeof body?.detail === "string" ? body.detail : body?.detail ? JSON.stringify(body.detail).slice(0, 300) : res.statusText;
      throw new JevError(res.status, res.status === 401 ? "Jev: invalid API key" : `Jev ${res.status}: ${detail}`);
    }
  }
}
