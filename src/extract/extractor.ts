import type { KnowledgeBase } from "../core/kb.js";
import type {
  ConnectionType,
  EntityType,
  SourceOrigin,
} from "../core/types.js";
import { exportVocabulary } from "../core/vocabulary.js";
import {
  LLMAbortError,
  LLMHttpError,
  type LLMProvider,
} from "../llm/provider.js";
import { DEFAULT_CHAR_LIMIT } from "./defaults.js";
import { splitIntoChunks, type Chunk } from "./chunker.js";
import { buildExtractionPrompt } from "./prompts.js";
import {
  parseExtraction,
  type ParsedExtraction,
} from "./parser.js";
import {
  stripBase64Images,
  condenseCodeBlocks,
  truncateAtBoundary,
} from "./preprocess.js";
import { sha256Hex } from "./content-hash.js";

export interface ExtractFileInput {
  path: string;
  /** Explicit content string. Optional if `getContent` lazy reader is provided. */
  content?: string;
  /** Lazy reader function that resolves the content string on demand. */
  getContent?: () => Promise<string>;
  mtime: number;
  /** SHA-256 hex digest of `content`. Optional; computed on demand if missing. */
  contentHash?: string;
  origin: SourceOrigin;
}

export interface ExtractFileArgs {
  provider: LLMProvider;
  kb: KnowledgeBase;
  file: ExtractFileInput;
  model: string;
  outputLanguage?: string;
  signal?: AbortSignal;
  charLimit?: number;
  /**
   * Pre-computed vocabulary snapshot to include in the prompt.
   * When provided, the per-file `exportVocabulary(kb)` call is skipped.
   * Callers that process many files (e.g. `runExtraction`) should freeze
   * this once at batch start to avoid O(n²) re-exports.
   */
  vocabulary?: string;
  /** Resolved content string if already loaded by caller. */
  resolvedContent?: string;
  /** Resolved content hash if already computed by caller. */
  resolvedContentHash?: string;
  /** Called with the raw LLM response when it cannot be parsed, so the
   *  caller can include a diagnostic preview in the failure log. */
  onParseError?: (raw: string) => void;
  /**
   * When enabled (default), files longer than `charLimit` are split into
   * chunks and each chunk is extracted separately. This preserves
   * information from the whole document instead of truncating the tail.
   * Disable to keep the legacy truncate-at-limit behaviour.
   */
  chunkingEnabled?: boolean;
  /** Max number of chunks per file. Defaults to DEFAULT_MAX_CHUNKS. */
  maxChunks?: number;
  /** Overlap characters repeated at the start of each chunk (except the
   *  first). Defaults to DEFAULT_CHUNK_OVERLAP_CHARS. */
  chunkOverlapChars?: number;
  /** Context window size used for the request (Ollama num_ctx). The
   *  extraction prompt is sized so vocabulary + content fit into it. */
  numCtx?: number;
  /** Wait times in ms between retries after transient gateway errors
   *  (502/503/504). Defaults to DEFAULT_RETRY_DELAYS_MS. */
  retryDelaysMs?: number[];
  /** Called while a chunk is being extracted so callers can show live
   *  progress (chunk index and streamed characters). */
  onProgress?: (progress: {
    chunk: number;
    chunks: number;
    receivedChars: number;
  }) => void;
}

/**
 * Short system message for extraction. The detailed rules and the JSON schema
 * live in the user prompt (prompts.ts); this message only keeps the system
 * instructions aligned with it (JSON only, no markdown, no thinking).
 */
export const EXTRACTION_SYSTEM_PROMPT =
  "Gib ausschließlich ein gültiges JSON-Objekt nach dem Schema im Nutzerprompt aus. " +
  "Kein Text davor oder danach, keine Markdown-Blöcke, keine Kommentare, keine Denkschritte. " +
  "Übernimm Namen, Fachbegriffe und Zitate unverändert aus dem Dokument und erfinde nichts hinzu.";

/** Conservative characters-per-token estimate for German markdown text. */
const CHARS_PER_TOKEN_ESTIMATE = 2.5;
/** Vocabulary characters we always keep when fitting the prompt. */
const MIN_VOCAB_CHARS = 1200;
/** Do not split a chunk further below this many characters on retry. */
const MIN_CONTENT_CHARS = 500;
/** HTTP statuses that mean the provider or gateway timed out. */
const TRANSIENT_STATUSES: ReadonlySet<number> = new Set([502, 503, 504]);
/** Wait times between retries on transient gateway errors. */
const DEFAULT_RETRY_DELAYS_MS = [1500, 3000];
/** Maximum recursion depth when retrying an over-long prompt. */
const MAX_CONTEXT_SPLIT_DEPTH = 4;

/** Trim a vocabulary string to at most `maxChars`, keeping whole lines. */
function trimVocabulary(vocab: string, maxChars: number): string {
  if (vocab.length <= maxChars) return vocab;
  if (maxChars <= 0) return "";
  const marker = "[weitere Vokabel-Einträge gekürzt]";
  const kept: string[] = [];
  let used = marker.length + 1;
  for (const line of vocab.split("\n")) {
    const cost = line.length + 1;
    if (used + cost > maxChars) break;
    kept.push(line);
    used += cost;
  }
  kept.push(marker);
  return kept.join("\n");
}

/** Does this error mean the prompt exceeded the model's context window? */
function isContextLengthError(e: unknown): boolean {
  if (!(e instanceof LLMHttpError)) return false;
  if (e.status !== 400) return false;
  return /context|prompt.*(long|length)|too long/i.test(e.message);
}

/** Wait `ms` milliseconds, but stop early when the caller aborts. */
function waitMs(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new LLMAbortError());
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new LLMAbortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Does this error mean the provider or gateway did not answer in time? */
function isTransientProviderError(e: unknown): e is LLMHttpError {
  return (
    e instanceof LLMHttpError &&
    e.status !== null &&
    TRANSIENT_STATUSES.has(e.status)
  );
}

/** Split a chunk in half for a context-overflow retry. */
function splitForRetry(text: string): string[] {
  const hardSplit = (): string[] => {
    const mid = Math.floor(text.length / 2);
    return [text.slice(0, mid), text.slice(mid)].filter(
      (s) => s.trim().length > 0,
    );
  };
  if (text.length <= MIN_CONTENT_CHARS * 2) return hardSplit();
  const chunks = splitIntoChunks(text, {
    chunkSize: Math.floor(text.length / 2),
    overlapChars: 0,
    maxChunks: 4,
  });
  const parts = chunks.map((c) => c.text).filter((s) => s.trim().length > 0);
  if (parts.length <= 1 || parts.some((p) => p.length >= text.length)) {
    return hardSplit();
  }
  return parts;
}

/** Truncate a diagnostic preview for error messages. */
export function previewRawResponse(raw: string, max = 200): string {
  const singleLine = raw.replace(/\s+/g, " ").trim();
  if (singleLine.length <= max) return singleLine;
  return singleLine.slice(0, max) + "…";
}

const ENTITY_TYPES: ReadonlySet<EntityType> = new Set<EntityType>([
  "person",
  "org",
  "tool",
  "project",
  "book",
  "article",
  "place",
  "event",
  "other",
]);

const CONNECTION_TYPES: ReadonlySet<ConnectionType> = new Set<ConnectionType>([
  "influences",
  "uses",
  "critiques",
  "extends",
  "part-of",
  "created-by",
  "related-to",
  "applies-to",
  "contrasts-with",
]);

const ENTITY_TYPE_MAP: Record<string, EntityType> = {
  person: "person",
  personne: "person",
  persona: "person",
  personen: "person",
  leute: "person",
  org: "org",
  organization: "org",
  organisation: "org",
  company: "org",
  firma: "org",
  unternehmen: "org",
  tool: "tool",
  outil: "tool",
  herramienta: "tool",
  werkzeug: "tool",
  project: "project",
  projet: "project",
  proyecto: "project",
  projekt: "project",
  book: "book",
  livre: "book",
  libro: "book",
  buch: "book",
  article: "article",
  place: "place",
  lieu: "place",
  lugar: "place",
  ort: "place",
  event: "event",
  événement: "event",
  evento: "event",
  ereignis: "event",
};

const CONNECTION_TYPE_MAP: Record<string, ConnectionType> = {
  influences: "influences",
  influence: "influences",
  influye: "influences",
  beeinflusst: "influences",
  uses: "uses",
  utilise: "uses",
  usa: "uses",
  benutzt: "uses",
  verwendet: "uses",
  critiques: "critiques",
  critique: "critiques",
  kritisiert: "critiques",
  extends: "extends",
  étend: "extends",
  extiende: "extends",
  erweitert: "extends",
  "part-of": "part-of",
  "partie-de": "part-of",
  "parte-de": "part-of",
  "teil-von": "part-of",
  "created-by": "created-by",
  "créé-par": "created-by",
  "creado-por": "created-by",
  "erstellt-von": "created-by",
  "related-to": "related-to",
  "lié-à": "related-to",
  "relacionado-con": "related-to",
  "verknüpft-mit": "related-to",
  "applies-to": "applies-to",
  "s'applique-à": "applies-to",
  "se-aplica-a": "applies-to",
  "bezieht-sich-auf": "applies-to",
  "contrasts-with": "contrasts-with",
  "contraste-avec": "contrasts-with",
  "contrasta-con": "contrasts-with",
  "steht-im-kontrast-zu": "contrasts-with",
};

function normalizeEntityType(raw: string | undefined): EntityType {
  if (!raw) return "other";
  const low = raw.toLowerCase().trim();
  return ENTITY_TYPE_MAP[low] ?? (ENTITY_TYPES.has(low as EntityType) ? (low as EntityType) : "other");
}

function normalizeConnectionType(raw: string | undefined): ConnectionType {
  if (!raw) return "related-to";
  const low = raw.toLowerCase().trim();
  return (
    CONNECTION_TYPE_MAP[low] ??
    (CONNECTION_TYPES.has(low as ConnectionType)
      ? (low as ConnectionType)
      : "related-to")
  );
}

/** Mutate the KB from a single parsed extraction. */
function mergeParsedIntoKb(
  parsed: ParsedExtraction,
  kb: KnowledgeBase,
  sourcePath: string,
  generatedBy: string,
): void {
  for (const ent of parsed.entities) {
    const name = (ent.name ?? "").trim();
    if (!name) continue;
    const type = normalizeEntityType(ent.type);
    kb.addEntity({
      name,
      type,
      aliases: ent.aliases ?? [],
      facts: ent.facts ?? [],
      shortDescription: ent.short_description,
      generatedBy,
      source: sourcePath,
    });
  }

  for (const con of parsed.concepts) {
    const name = (con.name ?? "").trim();
    if (!name) continue;
    kb.addConcept({
      name,
      definition: String(con.definition ?? "").trim(),
      shortDescription: con.short_description,
      generatedBy,
      related: con.related ?? [],
      source: sourcePath,
    });
  }

  for (const conn of parsed.connections) {
    const from = (conn.from ?? "").trim();
    const to = (conn.to ?? "").trim();
    if (!from || !to) continue;
    const type = normalizeConnectionType(conn.type);
    kb.addConnection({
      from,
      to,
      type,
      description: conn.description ?? "",
      source: sourcePath,
    });
  }
}

/**
 * Extract structured knowledge from a single file and merge into the KB.
 *
 * When the file is longer than `charLimit` and chunking is enabled (default),
 * the content is split into manageable chunks and each chunk is extracted
 * separately. Parsed entities/concepts/connections from all chunks are merged
 * into the KB (deduplication happens via the KB's slug-based merge logic).
 * A failed chunk does not abort the file — successful chunks are still kept.
 * The source record is marked only once, after all chunks have been tried.
 *
 * Returns the first parsed extraction on success, or null if no chunk
 * produced a parseable response (the KB is untouched and the source is
 * NOT marked as processed — a later retry will re-attempt the file).
 */
export async function extractFile(
  args: ExtractFileArgs,
): Promise<ParsedExtraction | null> {
  const rawContent =
    args.resolvedContent ??
    args.file.content ??
    (args.file.getContent ? await args.file.getContent() : "");

  const limit = args.charLimit ?? DEFAULT_CHAR_LIMIT;
  const chunkingEnabled = args.chunkingEnabled !== false;
  const vocabulary = args.vocabulary ?? exportVocabulary(args.kb);
  const generatedBy = args.model ? `${args.model}` : "llm-wiki-german/1.1.0c";
  const outputLanguage = args.outputLanguage ?? "English";

  // Size requests so template + vocabulary + content fit into num_ctx.
  // Ollama rejects larger prompts with HTTP 400 ("prompt is longer than
  // the context length"). Before this guard the 300-entry vocabulary plus
  // an 8000-char chunk easily exceeded the default 8192 tokens.
  const templateOverhead =
    buildExtractionPrompt({
      vocabulary: "",
      sourcePath: args.file.path,
      content: "",
      outputLanguage,
    }).length + EXTRACTION_SYSTEM_PROMPT.length;
  const numCtx = args.numCtx && args.numCtx > 0 ? args.numCtx : 8192;
  const maxPromptChars = Math.floor(numCtx * CHARS_PER_TOKEN_ESTIMATE);
  const availableChars = Math.max(
    MIN_CONTENT_CHARS + MIN_VOCAB_CHARS,
    maxPromptChars - templateOverhead,
  );
  const minVocabBudget = Math.min(
    MIN_VOCAB_CHARS,
    Math.floor(availableChars / 3),
  );
  const effectiveLimit = Math.max(
    MIN_CONTENT_CHARS,
    Math.min(limit, availableChars - minVocabBudget),
  );

  // Clean base64 blobs and condense long code blocks *before* chunking so the
  // chunks contain only meaningful text. Truncation happens only when chunking
  // is disabled (legacy behaviour).
  const cleaned = stripBase64Images(rawContent);
  const condensed = condenseCodeBlocks(cleaned);
  const content = chunkingEnabled
    ? condensed
    : truncateAtBoundary(condensed, effectiveLimit);

  // Determine the chunks to process. A single chunk is used when the content
  // fits within the limit or chunking is disabled.
  const chunks: Chunk[] =
    chunkingEnabled && content.length > effectiveLimit
      ? splitIntoChunks(content, {
          chunkSize: effectiveLimit,
          overlapChars: args.chunkOverlapChars,
          maxChunks: args.maxChunks,
        })
      : [{ index: 1, text: content, startOffset: 0 }];

  const successful: ParsedExtraction[] = [];

  // Throttle progress callbacks: local models stream slowly, cloud models
  // stream fast — at most one update every 500 ms is enough for the UI.
  let lastProgressAt = 0;
  const reportProgress = (
    chunk: number,
    chunks: number,
    receivedChars: number,
    force = false,
  ): void => {
    if (!args.onProgress) return;
    const now = Date.now();
    if (!force && now - lastProgressAt < 500) return;
    lastProgressAt = now;
    args.onProgress({ chunk, chunks, receivedChars });
  };

  const processChunk = async (
    text: string,
    depth: number,
    chunkNo: number,
    chunkTotal: number,
  ): Promise<void> => {
    reportProgress(chunkNo, chunkTotal, 0, true);
    const allowedVocabChars = Math.max(
      0,
      maxPromptChars - templateOverhead - text.length,
    );
    const prompt = buildExtractionPrompt({
      vocabulary: trimVocabulary(vocabulary, allowedVocabChars),
      sourcePath: args.file.path,
      content: text,
      outputLanguage,
    });

    let raw = "";
    const retryDelays = args.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
    for (let attempt = 0; ; attempt++) {
      raw = "";
      try {
        for await (const piece of args.provider.complete({
          prompt,
          system: EXTRACTION_SYSTEM_PROMPT,
          model: args.model,
          signal: args.signal,
        })) {
          raw += piece;
          reportProgress(chunkNo, chunkTotal, raw.length);
        }
        break;
      } catch (e) {
        if (
          isContextLengthError(e) &&
          text.length > MIN_CONTENT_CHARS &&
          depth < MAX_CONTEXT_SPLIT_DEPTH
        ) {
          const parts = splitForRetry(text);
          for (const part of parts) {
            await processChunk(part, depth + 1, chunkNo, chunkTotal);
          }
          return;
        }
        if (isTransientProviderError(e)) {
          const delay = retryDelays[attempt];
          if (delay !== undefined && !args.signal?.aborted) {
            await waitMs(delay, args.signal);
            reportProgress(chunkNo, chunkTotal, 0, true);
            continue;
          }
          const tries = attempt + 1;
          throw new LLMHttpError(
            `Der Anbieter hat nicht geantwortet (HTTP ${e.status} nach ${tries} ${tries === 1 ? "Versuch" : "Versuchen"}). ` +
              `Bitte später erneut versuchen oder ein anderes Modell in den Einstellungen wählen. Ursache: ${e.message}`,
            e.status,
          );
        }
        throw e;
      }
    }

    const parsed = parseExtraction(raw);
    if (!parsed) {
      args.onParseError?.(raw);
      return; // skip this chunk; keep successful ones
    }

    successful.push(parsed);
    mergeParsedIntoKb(parsed, args.kb, args.file.path, generatedBy);
  };

  for (let i = 0; i < chunks.length; i++) {
    await processChunk(chunks[i].text, 0, i + 1, chunks.length);
  }

  const firstParsed = successful[0] ?? null;
  if (!firstParsed) {
    return null; // no usable extraction from any chunk
  }

  const finalHash =
    args.resolvedContentHash ??
    args.file.contentHash ??
    (await sha256Hex(rawContent));

  args.kb.markSource({
    path: args.file.path,
    summary: firstParsed.source_summary,
    shortDescription: firstParsed.source_summary_short,
    generatedBy,
    mtime: args.file.mtime,
    contentHash: finalHash,
    origin: args.file.origin,
  });

  return firstParsed;
}