import { __setLanguage } from "obsidian";
import { describe, expect, it } from "vitest";
import LlmWikiPlugin, {
  describeExtractionLanguage,
} from "../src/plugin.js";
import { buildExtractionPrompt } from "../src/extract/prompts.js";

describe("LlmWikiPlugin embedding model selection", () => {
  it("uses the custom embedding model for OpenAI-compatible providers", () => {
    const plugin = Object.create(LlmWikiPlugin.prototype) as LlmWikiPlugin;
    plugin.settings = {
      providerType: "openai-compatible",
      customOpenAIBaseUrl: "https://api.example.com",
      customOpenAIEmbeddingModel: "text-embedding-3-small",
      customOpenAIModel: "gpt-4o-mini",
    } as never;

    expect(plugin.activeEmbeddingModel).toBe("text-embedding-3-small");
  });

  it("falls back to the custom completion model when no embedding model is set", () => {
    const plugin = Object.create(LlmWikiPlugin.prototype) as LlmWikiPlugin;
    plugin.settings = {
      providerType: "openai-compatible",
      customOpenAIBaseUrl: "https://api.example.com",
      customOpenAIEmbeddingModel: "",
      customOpenAIModel: "text-embedding-3-small",
    } as never;

    expect(plugin.activeEmbeddingModel).toBe("text-embedding-3-small");
  });

  it("falls back to Ollama models when custom provider has no base URL", () => {
    const plugin = Object.create(LlmWikiPlugin.prototype) as LlmWikiPlugin;
    plugin.settings = {
      providerType: "openai-compatible",
      customOpenAIBaseUrl: "",
      customOpenAIEmbeddingModel: "text-embedding-3-small",
      customOpenAIModel: "gpt-4o-mini",
      ollamaModel: "gemma4:e4b-it-qat",
    } as never;

    expect(plugin.activeModel).toBe("gemma4:e4b-it-qat");
    expect(plugin.activeEmbeddingModel).toBe("embeddinggemma:latest");
  });

  it("uses provider defaults for built-in cloud providers", () => {
    const plugin = Object.create(LlmWikiPlugin.prototype) as LlmWikiPlugin;
    plugin.settings = {
      providerType: "openai",
    } as never;

    expect(plugin.activeEmbeddingModel).toBe("text-embedding-3-small");
  });

  it("allows a local Ollama embedding model independent of a cloud chat provider", () => {
    const plugin = Object.create(LlmWikiPlugin.prototype) as LlmWikiPlugin;
    plugin.settings = {
      providerType: "openai",
      embeddingProviderType: "ollama",
      ollamaEmbeddingModel: "embeddinggemma:latest",
    } as never;

    expect(plugin.activeEmbeddingModel).toBe("embeddinggemma:latest");
  });

  it("allows a local llama.cpp embedding model independent of a cloud chat provider", () => {
    const plugin = Object.create(LlmWikiPlugin.prototype) as LlmWikiPlugin;
    plugin.settings = {
      providerType: "anthropic",
      embeddingProviderType: "llama-cpp",
      llamaCppEmbeddingModel: "multilingual-e5-base-Q8_0",
    } as never;

    expect(plugin.activeEmbeddingModel).toBe("multilingual-e5-base-Q8_0");
  });
});

describe("extraction language selection", () => {
  it("uses the configured explicit language", () => {
    expect(describeExtractionLanguage("fr", "en")).toBe("French");
  });

  it("uses the Obsidian app language when set to auto", () => {
    expect(describeExtractionLanguage("app", "fr")).toBe("French");
  });

  it("falls back to a descriptive label for unknown app languages", () => {
    expect(describeExtractionLanguage("app", "pl")).toBe("Polnisch");
  });

  it("falls back safely for unknown persisted explicit values", () => {
    const label = describeExtractionLanguage("xx-custom", "en");
    expect(label.length).toBeGreaterThan(0);
    expect(label).not.toBe("English");
  });

  it("resolves the plugin getter via the current Obsidian language", () => {
    __setLanguage("de");
    try {
      const plugin = Object.create(LlmWikiPlugin.prototype) as LlmWikiPlugin;
      plugin.settings = {
        extractionOutputLanguage: "app",
      } as never;

      expect(plugin.extractionOutputLanguage).toBe("German");
    } finally {
      __setLanguage("en");
    }
  });

  it("produces the resolved app language in the extraction prompt", () => {
    __setLanguage("nl");
    try {
      const plugin = Object.create(LlmWikiPlugin.prototype) as LlmWikiPlugin;
      plugin.settings = {
        extractionOutputLanguage: "app",
      } as never;

      const prompt = buildExtractionPrompt({
        vocabulary: "(empty)",
        sourcePath: "note.md",
        content: "bonjour",
        outputLanguage: plugin.extractionOutputLanguage,
      });

      expect(prompt).toContain(
        "Die gesamte Ausgabe muss in Dutch erfolgen, unabhängig von der Sprache des Quelltexts.",
      );
    } finally {
      __setLanguage("en");
    }
  });

  it("does not replace placeholder tokens inside substituted user content", () => {
    const prompt = buildExtractionPrompt({
      vocabulary: "Known token {output_language}",
      sourcePath: "path-with-{content}.md",
      content: "Literal text {vocabulary}",
      outputLanguage: "Dutch",
    });

    expect(prompt).toContain("Known token {output_language}");
    expect(prompt).toContain("DOKUMENT (path-with-{content}.md):");
    expect(prompt).toContain("Literal text {vocabulary}");
    expect(prompt).toContain(
      "Die gesamte Ausgabe muss in Dutch erfolgen, unabhängig von der Sprache des Quelltexts.",
    );
  });
});
