/**
 * Settings UI section for embeddings — independent of the chat provider.
 * Allows a local embedding model (Ollama or Llama.cpp) while chat/extraction
 * uses a different provider or model.
 */

import { Setting } from "obsidian";
import type LlmWikiPlugin from "../../plugin.js";
import { ReindexConfirmationModal } from "../modal/reindex-modal.js";

export interface EmbeddingSectionHandlers {
  rerender: () => void;
}

type EmbeddingProviderSetting = "same" | "ollama" | "llama-cpp";

const EMBEDDING_PROVIDER_LABELS: Record<EmbeddingProviderSetting, string> = {
  same: "Wie Chat-Anbieter",
  ollama: "Ollama (lokal)",
  "llama-cpp": "Llama.cpp (lokal)",
};

export function renderEmbeddingSection(
  containerEl: HTMLElement,
  plugin: LlmWikiPlugin,
  handlers: EmbeddingSectionHandlers,
): void {
  new Setting(containerEl).setName("Embeddings").setHeading();

  new Setting(containerEl)
    .setName("Embedding-Anbieter")
    .setDesc(
      "Anbieter für die Vektorisierung der semantischen Suche. Kann unabhängig vom Chat- und Extraktionsmodell gewählt werden.",
    )
    .addDropdown((dropdown) => {
      for (const value of Object.keys(
        EMBEDDING_PROVIDER_LABELS,
      ) as EmbeddingProviderSetting[]) {
        dropdown.addOption(value, EMBEDDING_PROVIDER_LABELS[value]);
      }
      dropdown.setValue(plugin.settings.embeddingProviderType ?? "same");
      dropdown.onChange(async (value) => {
        const prevModel = plugin.activeEmbeddingModel;
        plugin.settings.embeddingProviderType =
          value as EmbeddingProviderSetting;
        await plugin.saveSettings();
        plugin.rebuildProvider();
        handlers.rerender();
        const nextModel = plugin.activeEmbeddingModel;
        if (nextModel !== prevModel) {
          new ReindexConfirmationModal(plugin.app, plugin, nextModel).open();
        }
      });
    });

  const configured = plugin.settings.embeddingProviderType ?? "same";
  const effective =
    configured === "same"
      ? plugin.settings.providerType === "llama-cpp"
        ? "llama-cpp"
        : plugin.settings.providerType === "ollama"
          ? "ollama"
          : "same"
      : configured;

  new Setting(containerEl)
    .setName("Aktives Embedding-Modell")
    .setDesc(`Aktuell: ${plugin.activeEmbeddingModel}`);

  if (effective === "ollama") {
    if (configured === "ollama" && plugin.settings.providerType !== "ollama") {
      new Setting(containerEl)
        .setName("Ollama-URL")
        .setDesc("Basis-URL deines lokalen Ollama-Servers.")
        .addText((text) =>
          text
            .setPlaceholder("http://localhost:11434")
            .setValue(plugin.settings.ollamaUrl)
            .onChange(async (value) => {
              plugin.settings.ollamaUrl =
                value.trim() || "http://localhost:11434";
              await plugin.saveSettings();
              plugin.rebuildProvider();
            }),
        );
    }

    new Setting(containerEl)
      .setName("Ollama Embedding-Modell")
      .setDesc(
        "Lokales Modell zur Vektorisierung (z. B. embeddinggemma:latest). Standard: embeddinggemma:latest",
      )
      .addText((text) => {
        let prevValue = plugin.settings.ollamaEmbeddingModel;
        text
          .setPlaceholder("embeddinggemma:latest")
          .setValue(plugin.settings.ollamaEmbeddingModel)
          .onChange(async (value) => {
            plugin.settings.ollamaEmbeddingModel = value.trim();
            await plugin.saveSettings();
          });

        text.inputEl.addEventListener("blur", () => {
          const currentValue = plugin.settings.ollamaEmbeddingModel;
          if (currentValue !== prevValue) {
            prevValue = currentValue;
            new ReindexConfirmationModal(
              plugin.app,
              plugin,
              plugin.activeEmbeddingModel,
            ).open();
          }
        });
      });
  } else if (effective === "llama-cpp") {
    if (
      configured === "llama-cpp" &&
      plugin.settings.providerType !== "llama-cpp"
    ) {
      new Setting(containerEl)
        .setName("Llama.cpp-URL")
        .setDesc("Basis-URL deines lokalen llama.cpp Servers.")
        .addText((text) =>
          text
            .setPlaceholder("http://localhost:8080")
            .setValue(plugin.settings.llamaCppUrl)
            .onChange(async (value) => {
              plugin.settings.llamaCppUrl =
                value.trim() || "http://localhost:8080";
              await plugin.saveSettings();
              plugin.rebuildProvider();
            }),
        );
    }

    new Setting(containerEl)
      .setName("Llama.cpp Embedding-Modell")
      .setDesc(
        "Name des Embedding-Modells (falls der Server mit --embeddings gestartet wurde).",
      )
      .addText((text) => {
        let prevValue = plugin.settings.llamaCppEmbeddingModel;
        text
          .setPlaceholder("Llama-Modellname")
          .setValue(plugin.settings.llamaCppEmbeddingModel)
          .onChange(async (value) => {
            plugin.settings.llamaCppEmbeddingModel = value.trim();
            await plugin.saveSettings();
          });

        text.inputEl.addEventListener("blur", () => {
          const currentValue = plugin.settings.llamaCppEmbeddingModel;
          if (currentValue !== prevValue) {
            prevValue = currentValue;
            new ReindexConfirmationModal(
              plugin.app,
              plugin,
              plugin.activeEmbeddingModel,
            ).open();
          }
        });
      });
  } else if (configured === "same" && plugin.settings.providerType === "openai-compatible") {
    new Setting(containerEl)
      .setName("Embedding-Modell (eigener Anbieter)")
      .setDesc(
        "Optional. Standardmäßig wird das Completion-Modell verwendet, wenn leer gelassen.",
      )
      .addText((text) => {
        let prevValue = plugin.settings.customOpenAIEmbeddingModel;
        text
          .setPlaceholder("Name des Embedding-Modells")
          .setValue(plugin.settings.customOpenAIEmbeddingModel)
          .onChange(async (value) => {
            plugin.settings.customOpenAIEmbeddingModel = value.trim();
            await plugin.saveSettings();
          });

        text.inputEl.addEventListener("blur", () => {
          const currentValue = plugin.settings.customOpenAIEmbeddingModel;
          if (currentValue !== prevValue) {
            prevValue = currentValue;
            new ReindexConfirmationModal(
              plugin.app,
              plugin,
              plugin.activeEmbeddingModel,
            ).open();
          }
        });
      });
  }
}
