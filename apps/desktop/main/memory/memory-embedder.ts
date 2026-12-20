/**
 * Text embeddings for memory search, from the Gemini API.
 *
 * Embedding sends the memory text (or the search words) to Google, so main
 * calls it only while "Remember conversations" is on. The key goes in a
 * request header, never in the URL, and errors never repeat it or the text.
 */

export type EmbeddingTask = "document" | "query";

export interface Embedder {
  /** Names the vector space. A different name means saved vectors cannot be compared. */
  readonly model: string;
  readonly dims: number;
  embed(text: string, task: EmbeddingTask): Promise<Float32Array>;
}

export const DEFAULT_EMBEDDING_MODEL = "gemini-embedding-001";
/** 768 keeps the file small and is one of the sizes the model documents. */
export const DEFAULT_EMBEDDING_DIMS = 768;
const DEFAULT_TIMEOUT_MS = 5000;
const ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models";

export interface GeminiEmbedderOptions {
  /** Read on every call, so a key saved later is picked up. */
  getApiKey: () => string | undefined;
  model?: string;
  dims?: number;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

export class GeminiEmbedder implements Embedder {
  readonly model: string;
  readonly dims: number;
  private readonly getApiKey: () => string | undefined;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: GeminiEmbedderOptions) {
    this.getApiKey = options.getApiKey;
    this.model = options.model ?? DEFAULT_EMBEDDING_MODEL;
    this.dims = options.dims ?? DEFAULT_EMBEDDING_DIMS;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = options.fetch ?? globalThis.fetch;
  }

  async embed(text: string, task: EmbeddingTask): Promise<Float32Array> {
    const key = this.getApiKey();
    if (!key) throw new Error("no Gemini API key for embeddings");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let response: Response;
    try {
      response = await this.fetchImpl(`${ENDPOINT}/${this.model}:embedContent`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({
          content: { parts: [{ text }] },
          taskType: task === "query" ? "RETRIEVAL_QUERY" : "RETRIEVAL_DOCUMENT",
          outputDimensionality: this.dims,
        }),
        signal: controller.signal,
      });
    } catch {
      throw new Error(
        controller.signal.aborted
          ? "embedding request timed out"
          : "embedding request failed (network error)",
      );
    } finally {
      clearTimeout(timer);
    }
    // The body can echo the key or the text, so report the status only.
    if (!response.ok) throw new Error(`embedding request failed (HTTP ${response.status})`);
    let values: unknown;
    try {
      values = ((await response.json()) as { embedding?: { values?: unknown } }).embedding?.values;
    } catch {
      throw new Error("embedding reply was not JSON");
    }
    if (
      !Array.isArray(values) ||
      values.length !== this.dims ||
      !values.every((v) => typeof v === "number" && Number.isFinite(v))
    ) {
      throw new Error(`embedding reply did not hold ${this.dims} numeric values`);
    }
    const vector = Float32Array.from(values as number[]);
    const norm = Math.hypot(...vector);
    return norm > 0 ? vector.map((x) => x / norm) : vector;
  }
}
