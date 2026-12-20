import { describe, it, expect } from "vitest";
import { KnowledgeBase } from "../../src/core/kb.js";
import {
  resolveCrossNamespaceCollision,
  looksLikeConcept,
} from "../../src/core/collision.js";

/** Vollstaendige Fakten der Kontrollfaelle aus dem Live-Wiki. */
const FULL_FACTS = {
  bbcMicrobit: [
    "Der BBC micro:bit ist ein kleiner, mikrocontroller-basierter Computer und ein programmierbares Computing Device, das von der BBC entwickelt wurde, um in Schulen in Großbritannien eingesetzt zu werden.",
    "Er verfügt über einen integrierten ARM-Cortex-M0 Mikrocontroller und besitzt insgesamt 20 nummerierte Pins (0-20).",
    "Die Hardware beinhaltet eine LED-Matrix zur Anzeige von Text, Bildern und Zahlen sowie einen integrierten Beschleunigungssensor (Accelerometer) und die Tasten A und B.",
    "Das Gerät läuft eine spezielle Version von MicroPython und unterstützt die Programmiersprache Python, was es zur Zielplattform für MicroPython-Programmierung macht.",
    "Der micro:bit dient als Hardware-Plattform für Bildungsprojekte (Python For Kids), ist die Grundlage für fächerübergreifenden Unterricht und die Projekte im OER Schulbuch.",
    "Er kann Programme über USB-Kabel oder Bluetooth übertragen und verarbeitet Benutzereingaben über die Tasten A und B, Schütteln oder externe Geräte.",
    "Als Basis für IoT-Geräte-Umwandlungen kann er über den Serial Port (P0 und P1) mit Geräten wie dem ESP-01 kommunizieren und verfügt über spezifische Pin-Funktionen für die LED-Steuerung (P2) und Servo-Ausgabe (PIN0).",
    "Er ist die direkte Vorlage für den Calliope mini und kann durch die Verwendung von Expansion Boards erweitert werden.",
    "Ist ein kleines computing device for children.",
  ].join(" "),
  anemometer: [
    "Ein Anemometer ist ein Windmessgerät zur Messung von Geschwindigkeit und Richtungsangaben.",
    "Es kann verschiedene Bauformen haben, darunter das Schalenkreuz oder Ultraschall-Modelle.",
    "Das Schalenkreuzanemometer misst die Rotationsrate von Halbkugeln; ein Ultraschall-Anemometer nutzt Zeitunterschiede zwischen Senden und Empfangen.",
  ].join(" "),
  windfahne: [
    "Dient zur Abschätzung von Windrichtung und -stärke.",
    "Wird oft auf Turmen installiert, um die Richtung anzuzeigen.",
    "Der Windsack dient im Straßenverkehr als Warnsystem vor Seitenwinden.",
  ].join(" "),
  obsidian: [
    "Obsidian ist ein modernes, leistungsstarkes Personal Knowledge Management (PKM) System und Knowledge Toolkit ('zweites Gehirn'), das zur Verwaltung von Wissen, IT-Dokumentation, Unterrichtsplänen und Essays dient.",
    "Die Anwendung speichert alle Daten in Plain Markdown-Dateien innerhalb eines lokalen Vault auf dem eigenen Computer, was eine universelle Lesbarkeit gewährleistet.",
    "Obsidian unterstützt Standard-Markdown sowie erweiterte Syntax wie YAML Frontmatter, bidirektionale Verknüpfungen (Wikilinks [[]]), Tags (#tag), Callouts (> [!note]), Code Blocks und die Darstellung von LaTeX über MathJax oder Mermaid-Diagramme.",
    "Kernfunktionen umfassen den Tag-Bereich, das Schnellwechsel-Fenster sowie die Möglichkeit, spezifische Abschnitte oder Blöcke innerhalb einer Notiz zu verlinken (ergänzt durch 'Random Note').",
    "Obsidian dient als Host-Anwendung und Plattform für die Integration von LLMs und Agenten; es ermöglicht RAG-Anwendungen, indem Vault-Dateien durchsucht und gefiltert werden.",
    "Die Integration von LLMs kann über spezifische Modelle wie mistral-nemo:12b-instruct-2407-q3_K_M erfolgen, wobei Plugins (QuickAdd, Templater, Promptbox) die Funktionalität erweitern.",
    "Die Verwaltung des Vault und Workspaces erfolgt lokal; Synchronisation kann entweder über teure SaaS-Funktionen oder Client-Plugins wie LiveSync ermöglicht werden.",
    "Obsidian wird als IDE 'Frontend' verwendet, um Rohdaten, das kompilierte Wiki sowie abgeleitete Visualisierungen anzuzeigen und zu rendern.",
    "Der Autor (Harald March) nutzt Obsidian zur Wissensverwaltung; es dient ihm als Arbeitsumgebung des Lehrers für die Erstellung von Notizen, Highlights aus Büchern und der Pflege seines Digital Garden.",
    "Ich arbeite mit Obsidian...",
    "Wird als Plattform zur Wissensverwaltung und Notizen genannt.",
    "Wird im Workflow als Werkzeug zum Wissensmanagement genannt.",
    "Dient der Organisation von Notizen und Unterrichtsmaterialien.",
    "Die Arbeitsumgebung des Lehrers umfasst Tools wie Obsidian und Markdown für das Wissensmanagement.",
    "Der Prompt ist darauf ausgelegt, Inhalte in einem strukturierten Notizformat zu speichern.",
    "Wird im empfohlenen Workflow als Ort zur Pflege von Fachnotizen und Bausteinen genutzt.",
    "Dient dazu, Inhalte zu generieren, die anschließend in Kova für Präsentationen verwendet werden.",
    "Es dient als Host-Plattform (Vault) und Oberfläche zur Verwaltung von Notizen.",
    "Wird als Arbeitsumgebung genutzt",
    "Bietet eine native Integration für Mermaid",
    "Verfügt über eine Canvas-Funktion für visuelles Denken",
    "Unterstützt Personal Knowledge Management (PKM)",
  ].join(" "),
};

/**
 * Der Entity-Typ allein ist kein verlaessliches Kriterium: das LLM vergibt
 * "tool" auch fuer fachliche Begriffe ("Amplitude", "Atom"). Die Regel
 * wertet deshalb Typ UND Beschreibung.
 *
 * Kontrollfaelle aus dem Live-Wiki:
 *   amplitude      -> KONZEPT  (Physikbegriff, trotz type=tool)
 *   anemometer     -> Entity   (echtes Messgeraet)
 *   bbc-microbit   -> Entity   (echte Hardware)
 *   accelerometer  -> Entity   (echter Sensor)
 */
describe("looksLikeConcept", () => {
  it("erkennt fachliche Begriffe trotz type=tool", () => {
    expect(
      looksLikeConcept(
        "Wird verwendet, um neue Funktionen zu testen und das Erlebnis dieser Features zu optimieren.",
      ),
    ).toBe(true);
  });

  it("erkennt Begriffe, die als Begriff bezeichnet werden", () => {
    expect(looksLikeConcept("Die Amplitude ist die maximale Auslenkung einer Welle.")).toBe(
      true,
    );
    expect(looksLikeConcept("Ein Fachbegriff, der als Tag im Dokument vorhanden ist.")).toBe(
      true,
    );
  });

  it("erkennt echte Geraete NICHT als Begriff", () => {
    expect(
      looksLikeConcept("Ein Anemometer ist ein Windmessgerät zur Messung der Windgeschwindigkeit."),
    ).toBe(false);
    expect(
      looksLikeConcept("Der BBC micro:bit ist ein kleiner, mikrocontroller-basierter Computer."),
    ).toBe(false);
    expect(
      looksLikeConcept("Misst Bewegung. Bietet Rohdaten für die X-Achse (get_x())."),
    ).toBe(false);
  });

  it("wertet reine Funktionsbeschreibungen nicht als Begriff", () => {
    expect(looksLikeConcept("Dient zur Abschätzung von Windrichtung und -stärke.")).toBe(false);
    expect(looksLikeConcept("Wird verwendet, um die Windstärke zu klassifizieren.")).toBe(false);
    expect(looksLikeConcept("Es fungiert als LMS-System innerhalb der Plattform.")).toBe(false);
  });

  it("erkennt abstrakte Einordnungen als Begriff", () => {
    expect(looksLikeConcept("Ist ein Format für Kern-CSV-Dateien.")).toBe(true);
    expect(looksLikeConcept("Es ist eine Technik zur Verbindung mit externem Wissen.")).toBe(true);
    expect(looksLikeConcept("Die Fata Morgana wird als optische Täuschung beschrieben.")).toBe(true);
  });

  it("erkennt echte Geräte trotz Funktionsangaben nicht als Begriff", () => {
    expect(looksLikeConcept(FULL_FACTS.anemometer)).toBe(false);
    expect(looksLikeConcept(FULL_FACTS.bbcMicrobit)).toBe(false);
  });

  it("erkennt Windfahne und Obsidian trotz Verwendungsangaben nicht als Begriff", () => {
    expect(looksLikeConcept(FULL_FACTS.windfahne)).toBe(false);
    expect(looksLikeConcept(FULL_FACTS.obsidian)).toBe(false);
  });
});

describe("resolveCrossNamespaceCollision — Typ UND Beschreibung", () => {
  it("migriert abstrakte und klassifizierende Beschreibungen zum Konzept", () => {
    const cases: Array<{ id: string; text: string }> = [
      { id: "csv-format", text: "Ist ein Format für Kern-CSV-Dateien." },
      { id: "rag", text: "Es ist eine Technik, die LLMs mit externem Wissen und Datenquellen verbindet." },
      { id: "url-shortener", text: "Wird als Beispiel für ein früheres Projekt genannt." },
    ];
    for (const { id, text } of cases) {
      const d = resolveCrossNamespaceCollision({
        newId: id,
        newName: id,
        newKind: "concept",
        existingKind: "entity",
        existingId: id,
        existingName: id,
        existingType: "tool",
        existingText: text,
      });
      expect(d.action, id).toBe("merge");
      expect(d.target, id).toBe("concept");
    }
  });

  it("behaelt Entities mit reinen Funktionsangaben (dient/verwendet/fungiert)", () => {
    const cases = [
      "Dient zur Abschätzung von Windrichtung und -stärke.",
      "Wird verwendet, um die Windstärke zu klassifizieren.",
      "Es fungiert als LMS-System für die Integration von Inhalten.",
    ];
    for (const text of cases) {
      const d = resolveCrossNamespaceCollision({
        newId: "x",
        newName: "X",
        newKind: "concept",
        existingKind: "entity",
        existingId: "x",
        existingName: "X",
        existingType: "tool",
        existingText: text,
      });
      expect(d.action, text).toBe("create");
    }
  });

  it("schutzt person/org/place/event/book/article vor Migration", () => {
    for (const type of ["person", "org", "place", "event", "book", "article"]) {
      const d = resolveCrossNamespaceCollision({
        newId: "x",
        newName: "X",
        newKind: "concept",
        existingKind: "entity",
        existingId: "x",
        existingName: "X",
        existingType: type,
        existingText: "Ist ein Format und wird als Begriff beschrieben.",
      });
      expect(d.action, type).toBe("create");
    }
  });

  it("behaelt BBC micro:bit, Anemometer, Windfahne und Obsidian mit vollstaendigen Fakten als Entity", () => {
    const cases: Array<{ id: string; text: string }> = [
      { id: "bbc-micro-bit", text: FULL_FACTS.bbcMicrobit },
      { id: "anemometer", text: FULL_FACTS.anemometer },
      { id: "windfahne", text: FULL_FACTS.windfahne },
      { id: "obsidian", text: FULL_FACTS.obsidian },
    ];
    for (const { id, text } of cases) {
      const d = resolveCrossNamespaceCollision({
        newId: id,
        newName: id,
        newKind: "concept",
        existingKind: "entity",
        existingId: id,
        existingName: id,
        existingType: "tool",
        existingText: text,
      });
      expect(d.action, id).toBe("create");
      expect(d.target, id).toBe("concept");
    }
  });

  it("behaelt Anemometer trotz Konzept-Kollision als Entity", () => {
    const d = resolveCrossNamespaceCollision({
      newId: "anemometer",
      newName: "Anemometer",
      newKind: "concept",
      existingKind: "entity",
      existingId: "anemometer",
      existingName: "Anemometer",
      existingType: "tool",
      existingText:
        "Ein Anemometer ist ein Windmessgerät zur Messung der Windgeschwindigkeit. Es kann verschiedene Bauformen haben.",
      newText: "Das Messgerät zur Erfassung des Windes.",
    });
    expect(d.action).toBe("create");
  });

  it("behaelt BBC micro:bit als Entity und legt hoechstens ein Konzept daneben an", () => {
    const kb = new KnowledgeBase();
    kb.addEntity({
      name: "BBC micro:bit",
      type: "tool",
      facts: ["Der BBC micro:bit ist ein kleiner, mikrocontroller-basierter Computer."],
      source: "Notizen/A.md",
    });
    kb.addConcept({
      name: "BBC micro:bit",
      definition: "Ein Einplatinencomputer fuer Bildung.",
      source: "Notizen/B.md",
    });
    expect(kb.getEntity("BBC micro:bit")).toBeDefined();
    expect(kb.getConcept("BBC micro:bit")).toBeDefined();
  });

  it("laesst ein echtes Geraet als Entity und ein Konzept coexistieren", () => {
    const d = resolveCrossNamespaceCollision({
      newId: "anemometer",
      newName: "Anemometer",
      newKind: "concept",
      existingKind: "entity",
      existingId: "anemometer",
      existingName: "Anemometer",
      existingType: "tool",
      existingText: "Ein Anemometer ist ein Windmessgerät zur Messung der Windgeschwindigkeit.",
    });
    expect(d.action).toBe("create");
  });

  it("migriert einen fachlichen Begriff mit type=tool zum Konzept", () => {
    const d = resolveCrossNamespaceCollision({
      newId: "amplitude",
      newName: "Amplitude",
      newKind: "concept",
      existingKind: "entity",
      existingId: "amplitude",
      existingName: "Amplitude",
      existingType: "tool",
      existingText:
        "Wird verwendet, um neue Funktionen zu testen und das Erlebnis dieser Features zu optimieren.",
    });
    expect(d.action).toBe("merge");
    expect(d.target).toBe("concept");
  });

  it("migriert eine unklassifizierte other-Entity immer", () => {
    const d = resolveCrossNamespaceCollision({
      newId: "abfrage",
      newName: "Abfrage",
      newKind: "entity",
      newType: "other",
      existingKind: "concept",
      existingId: "abfrage",
      existingName: "Abfrage",
    });
    expect(d.action).toBe("merge");
    expect(d.target).toBe("concept");
  });
});

describe("KnowledgeBase — Kollisionsschutz im echten Betrieb", () => {
  it("verschiebt einen fachlichen Begriff mit type=tool ins Konzept", () => {
    const kb = new KnowledgeBase();
    kb.addEntity({
      name: "Amplitude",
      type: "tool",
      facts: [
        "Wird verwendet, um neue Funktionen zu testen und das Erlebnis dieser Features zu optimieren.",
      ],
      source: "Notizen/A.md",
    });
    kb.addConcept({
      name: "Amplitude",
      definition: "Die Amplitude ist die maximale Auslenkung einer Welle von ihrer Ruheposition.",
      source: "Notizen/B.md",
    });

    // Das Konzept gewinnt, die "tool"-Entity wird migriert.
    expect(kb.getEntity("Amplitude")).toBeUndefined();
    const concept = kb.getConcept("Amplitude");
    expect(concept).toBeDefined();
    expect(concept!.definition).toContain("maximale Auslenkung");
    // Die Entity-Fakten und -Quellen sind nicht verloren.
    expect(concept!.definition).toContain("neue Funktionen zu testen");
    expect(concept!.sources).toEqual(
      expect.arrayContaining(["Notizen/A.md", "Notizen/B.md"]),
    );
  });

  it("behaelt ein echtes Geraet als Entity und erzeugt zusaetzlich ein Konzept", () => {
    const kb = new KnowledgeBase();
    kb.addEntity({
      name: "Anemometer",
      type: "tool",
      facts: ["Ein Anemometer ist ein Windmessgerät zur Messung der Windgeschwindigkeit."],
      source: "Notizen/A.md",
    });
    kb.addConcept({
      name: "Anemometer",
      definition: "Ein Anemometer ist das spezifische Messgerät zur Erfassung des Windes.",
      source: "Notizen/B.md",
    });

    expect(kb.getEntity("Anemometer")).toBeDefined();
    expect(kb.getConcept("Anemometer")).toBeDefined();
  });

  it("erzeugt bei wiederholter Extraktion keine Doppelungen", () => {
    const kb = new KnowledgeBase();
    for (let i = 0; i < 4; i++) {
      kb.addConcept({
        name: "Amplitude",
        definition: "Die Amplitude ist die maximale Auslenkung einer Welle.",
        source: `Notizen/${i}.md`,
      });
      kb.addEntity({
        name: "Amplitude",
        type: "tool",
        facts: ["Wird verwendet, um neue Funktionen zu testen."],
        source: `Notizen/${i}.md`,
      });
    }
    const entityIds = kb.allEntities().map((e) => e.id);
    const conceptIds = kb.allConcepts().map((c) => c.id);
    expect(entityIds.filter((id) => conceptIds.includes(id))).toEqual([]);
  });
});
