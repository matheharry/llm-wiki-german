/**
 * OpenAI provider — implements `LLMProvider` against the OpenAI
 * `/v1/chat/completions` (streaming SSE) and `/v1/embeddings` endpoints.
 */

import {
  LLMAbortError,
  LLMConnectError,
  LLMHttpError,
  LLMProtocolError,
  type CompletionOptions,
  type EmbedOptions,
  type LLMProvider,
} from "./provider.js";
import { findModel } from "./catalog.js";
import { requestUrl } from "obsidian";

export interface OpenAIProviderOptions {
  apiKey?: string;
  /** Override base URL (for proxies / Azure). Defaults to https://api.openai.com. */
  baseUrl?: string;
  /** Models endpoint path or absolute URL. Defaults to /v1/models. */
  modelsEndpoint?: string;
  /** Completions endpoint path or absolute URL. Defaults to /v1/chat/completions. */
  completionsEndpoint?: string;
  /** Embeddings endpoint path or absolute URL. Defaults to /v1/embeddings. */
  embeddingsEndpoint?: string;
  /** Custom fetch; defaults to globalThis.fetch. Injected in tests. */
  fetchImpl?: typeof globalThis.fetch;
}

export class OpenAIProvider implements LLMProvider {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly modelsUrl: string;
  private readonly completionsUrl: string;
  private readonly embeddingsUrl: string;
  private readonly fetchImpl: typeof globalThis.fetch;
  /** Use Obsidian's requestUrl (no CORS) unless a fetch mock was injected. */
  private readonly useRequestUrl: boolean;

  constructor(opts: OpenAIProviderOptions) {
    this.apiKey = opts.apiKey ?? "";
    this.useRequestUrl = !opts.fetchImpl;
    this.baseUrl = normalizeBaseUrl(opts.baseUrl ?? "https://api.openai.com");
    this.modelsUrl = endpointUrl(
      this.baseUrl,
      normalizeEndpointOverride(opts.modelsEndpoint, "/v1/models"),
    );
    this.completionsUrl = endpointUrl(
      this.baseUrl,
      normalizeEndpointOverride(
        opts.completionsEndpoint,
        "/v1/chat/completions",
      ),
    );
    this.embeddingsUrl = endpointUrl(
      this.baseUrl,
      normalizeEndpointOverride(opts.embeddingsEndpoint, "/v1/embeddings"),
    );
    this.fetchImpl =
      opts.fetchImpl ?? ((...args) => globalThis.fetch(...args));
  }

  async ping(signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) return false;
    if (this.useRequestUrl) {
      try {
        const res = await withTimeout(
          requestUrl({
            url: this.modelsUrl,
            method: "GET",
            headers: authHeaders(this.apiKey),
            throw: false,
          }),
          5000,
        );
        return isOkStatus(res.status);
      } catch {
        return false;
      }
    }
    const internalAbort = new AbortController();
    const linkedAbort = (): void => internalAbort.abort();
    if (signal) signal.addEventListener("abort", linkedAbort, { once: true });
    const timer = setTimeout(() => internalAbort.abort(), 5000);
    try {
      const res = await this.fetchImpl(this.modelsUrl, {
        method: "GET",
        headers: authHeaders(this.apiKey),
        signal: internalAbort.signal,
      });
      return res.ok;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener("abort", linkedAbort);
    }
  }

  async listModels(): Promise<string[] | null> {
    if (this.useRequestUrl) {
      try {
        const res = await withTimeout(
          requestUrl({
            url: this.modelsUrl,
            method: "GET",
            headers: authHeaders(this.apiKey),
            throw: false,
          }),
          5000,
        );
        if (!isOkStatus(res.status)) return null;
        return parseModelIds(res.json as unknown);
      } catch {
        return null;
      }
    }
    const internalAbort = new AbortController();
    const timer = setTimeout(() => internalAbort.abort(), 5000);
    try {
      const response = await this.fetchImpl(this.modelsUrl, {
        method: "GET",
        headers: authHeaders(this.apiKey),
        signal: internalAbort.signal,
      });
      if (!response.ok) return null;
      return parseModelIds(await response.json());
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  showModel(model: string): Promise<{ contextLength: number | null }> {
    const entry = findModel(model);
    return Promise.resolve({ contextLength: entry?.contextLength ?? null });
  }

  async embed(opts: EmbedOptions): Promise<number[]> {
    if (opts.signal?.aborted) throw new LLMAbortError();

    if (this.useRequestUrl) {
      let res;
      try {
        res = await requestUrl({
          url: this.embeddingsUrl,
          method: "POST",
          contentType: "application/json",
          headers: authHeaders(this.apiKey),
          body: JSON.stringify({ model: opts.model, input: opts.text }),
          throw: false,
        });
      } catch (err) {
        throw new LLMConnectError(
          `OpenAI embeddings fetch failed: ${(err as Error).message}`,
        );
      }
      if (!isOkStatus(res.status)) {
        throw new LLMHttpError(
          `OpenAI embeddings returned ${res.status}`,
          res.status,
        );
      }
      const json = res.json as {
        data?: Array<{ embedding?: unknown }>;
      };
      return parseEmbedding(json);
    }

    let response: Response;
    try {
      response = await this.fetchImpl(this.embeddingsUrl, {
        method: "POST",
        headers: {
          ...authHeaders(this.apiKey),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: opts.model,
          input: opts.text,
        }),
        signal: opts.signal,
      });
    } catch (err) {
      if (
        opts.signal?.aborted ||
        (err instanceof DOMException && err.name === "AbortError")
      ) {
        throw new LLMAbortError();
      }
      throw new LLMConnectError(
        `OpenAI embeddings fetch failed: ${(err as Error).message}`,
      );
    }

    if (!response.ok) {
      throw new LLMHttpError(
        `OpenAI embeddings returned ${response.status}`,
        response.status,
      );
    }

    return parseEmbedding(await response.json());
  }

  complete(opts: CompletionOptions): AsyncIterable<string> {
    const url = this.completionsUrl;
    const legacyCompletions = isLegacyCompletionsUrl(url);
    const body = JSON.stringify({
      model: opts.model,
      stream: true,
      temperature: opts.temperature ?? 0.1,
      ...(legacyCompletions
        ? { prompt: opts.system ? `${opts.system}\n\n${opts.prompt}` : opts.prompt }
        : {
            messages: [
              ...(opts.system ? [{ role: "system", content: opts.system }] : []),
              { role: "user", content: opts.prompt },
            ],
          }),
    });
    const apiKey = this.apiKey;
    const fetchImpl = this.fetchImpl;
    const signal = opts.signal;
    const useRequestUrl = this.useRequestUrl;

    return (async function* () {
      if (signal?.aborted) throw new LLMAbortError();

      // Obsidian's fetch is blocked by CORS for local servers that do not send
      // Access-Control-Allow-Origin (e.g. FreeLLMAPI). requestUrl bypasses
      // CORS but cannot stream, so use a regular non-streaming request.
      if (useRequestUrl) {
        const nonStreamBody = JSON.stringify({
          model: opts.model,
          stream: false,
          temperature: opts.temperature ?? 0.1,
          ...(legacyCompletions
            ? { prompt: opts.system ? `${opts.system}\n\n${opts.prompt}` : opts.prompt }
            : {
                messages: [
                  ...(opts.system
                    ? [{ role: "system", content: opts.system }]
                    : []),
                  { role: "user", content: opts.prompt },
                ],
              }),
        });
        let res;
        try {
          res = await requestUrl({
            url,
            method: "POST",
            contentType: "application/json",
            headers: authHeaders(apiKey),
            body: nonStreamBody,
            throw: false,
          });
        } catch (e) {
          if (signal?.aborted) throw new LLMAbortError();
          throw new LLMConnectError(
            `OpenAI fetch failed: ${(e as Error).message}`,
          );
        }
        if (signal?.aborted) throw new LLMAbortError();
        if (!isOkStatus(res.status)) {
          const text = (res.text ?? "").trim();
          throw new LLMHttpError(
            `OpenAI returned ${res.status}: ${text.slice(0, 200)}`,
            res.status,
          );
        }
        let json: {
          choices?: Array<{
            message?: { content?: unknown };
            text?: unknown;
          }>;
        };
        try {
          json = (res.json ?? JSON.parse(res.text)) as typeof json;
        } catch {
          throw new LLMProtocolError("OpenAI returned non-JSON response");
        }
        const choice = json.choices?.[0];
        const content = choice?.message?.content ?? choice?.text;
        if (typeof content === "string") {
          if (content) yield content;
          return;
        }
        if (Array.isArray(content)) {
          for (const part of content) {
            if (
              part &&
              typeof part === "object" &&
              typeof (part as { text?: unknown }).text === "string"
            ) {
              const text = (part as { text: string }).text;
              if (text) yield text;
            }
          }
          return;
        }
        throw new LLMProtocolError("OpenAI response missing message content");
      }

      let response: Response;
      try {
        response = await fetchImpl(url, {
          method: "POST",
          headers: {
            ...authHeaders(apiKey),
            "Content-Type": "application/json",
          },
          body,
          signal,
        });
      } catch (e) {
        if (signal?.aborted) throw new LLMAbortError();
        throw new LLMConnectError(
          `OpenAI fetch failed: ${(e as Error).message}`,
        );
      }

      if (!response.ok) {
        const text = await response.text().catch(() => "");
        throw new LLMHttpError(
          `OpenAI returned ${response.status}: ${text.slice(0, 200)}`,
          response.status,
        );
      }
      if (!response.body) {
        throw new LLMProtocolError("OpenAI response had no body");
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      try {
        while (true) {
          if (signal?.aborted) throw new LLMAbortError();
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          let nl = buffer.indexOf("\n");
          while (nl !== -1) {
            const line = buffer.slice(0, nl).trim();
            buffer = buffer.slice(nl + 1);

            if (line === "data: [DONE]") return;
            if (line.startsWith("data: ")) {
              const token = parseSSEData(line.slice(6));
              if (token) yield token;
            }
            nl = buffer.indexOf("\n");
          }
        }
        // Handle any remaining data in buffer
        const tail = buffer.trim();
        if (tail === "data: [DONE]") return;
        if (tail.startsWith("data: ")) {
          const token = parseSSEData(tail.slice(6));
          if (token) yield token;
        }
      } finally {
        try {
          reader.releaseLock();
        } catch {
          /* ignore */
        }
      }
    })();
  }
}

function parseModelIds(json: unknown): string[] | null {
  const data = (json as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) return null;
  const ids = data
    .map((entry) => (entry as { id?: unknown } | null)?.id)
    .filter((id): id is string => typeof id === "string");
  return ids.length > 0 ? ids.sort((a, b) => a.localeCompare(b)) : null;
}

function parseEmbedding(json: unknown): number[] {
  const vec = (json as { data?: Array<{ embedding?: unknown }> } | null)
    ?.data?.[0]?.embedding;
  if (!Array.isArray(vec) || !vec.every((n) => typeof n === "number")) {
    throw new LLMProtocolError(
      "OpenAI embeddings response missing numeric embedding array",
    );
  }
  return vec;
}

function isOkStatus(status: number): boolean {
  return status >= 200 && status < 300;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });
}

function normalizeBaseUrl(raw: string): string {
  const noTrailingSlash = raw.replace(/\/+$/, "");
  // Accept both "https://host" and "https://host/v1" in settings,
  // and recover from mistakenly persisted ".../v1/v1" values.
  return noTrailingSlash.replace(/(?:\/v1)+$/i, "");
}

function endpointUrl(baseUrl: string, endpoint: string): string {
  if (/^https?:\/\//i.test(endpoint)) return endpoint;
  return `${baseUrl}/${endpoint.replace(/^\/+/, "")}`;
}

function normalizeEndpointOverride(
  endpoint: string | undefined,
  fallback: string,
): string {
  const trimmed = endpoint?.trim();
  return trimmed ? trimmed : fallback;
}

function authHeaders(apiKey: string): Record<string, string> {
  return apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
}

function isLegacyCompletionsUrl(url: string): boolean {
  try {
    const { pathname } = new URL(url);
    return (
      /\/completions\/?$/i.test(pathname) &&
      !/\/chat\/completions\/?$/i.test(pathname)
    );
  } catch {
    return (
      /\/completions\/?$/i.test(url) &&
      !/\/chat\/completions\/?$/i.test(url)
    );
  }
}

interface OpenAIStreamChunk {
  choices?: Array<{
    delta?: { content?: string };
    text?: string;
    finish_reason?: string | null;
  }>;
}

function parseSSEData(data: string): string | null {
  let parsed: OpenAIStreamChunk;
  try {
    parsed = JSON.parse(data) as OpenAIStreamChunk;
  } catch {
    throw new LLMProtocolError(
      `OpenAI returned non-JSON SSE data: ${data.slice(0, 100)}`,
    );
  }
  const choice = parsed.choices?.[0];
  const content = choice?.delta?.content ?? choice?.text;
  if (content === undefined || content === null) return null;
  return content;
}
