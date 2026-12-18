import type { ProgressEmitter } from "../runtime/progress.js";
import {
	formatIndexingLabel,
	type StatusBarState,
} from "./status-bar-format.js";

/**
 * Subscribes to a ProgressEmitter and updates a single HTMLElement
 * (Obsidian's status-bar item) with the formatted label.
 *
 * While a batch is running, a 1-second timer re-renders the label so the
 * elapsed time and ETA keep moving even during a long file extraction.
 */
export class StatusBarWidget {
	private batchStart = 0;
	private processed = 0;
	private skipped = 0;
	private total = 0;
	private chunk: { current: number; total: number } | null = null;
	private tickTimer: ReturnType<typeof setInterval> | null = null;

	constructor(
		private readonly el: Pick<HTMLElement, "setText">,
		emitter: ProgressEmitter,
	) {
		this.render({ state: "idle" });

		emitter.on("batch-started", (d) => {
			this.batchStart = Date.now();
			this.processed = 0;
			this.skipped = 0;
			this.total = d.total;
			this.chunk = null;
			this.startTicking();
			this.renderIndexing();
		});

		emitter.on("file-started", () => {
			this.chunk = null;
			this.renderIndexing();
		});

		emitter.on("file-progress", (d) => {
			this.chunk = { current: d.chunk, total: d.chunks };
			this.renderIndexing();
		});

		emitter.on("file-completed", (d) => {
			this.processed = d.index;
			this.chunk = null;
			this.renderIndexing();
		});

		emitter.on("file-failed", (d) => {
			this.processed = d.index;
			this.chunk = null;
			this.renderIndexing();
		});

		emitter.on("file-skipped", (d) => {
			this.processed = d.index;
			this.skipped++;
			this.chunk = null;
			this.renderIndexing();
		});

		emitter.on("batch-completed", () => {
			this.stopTicking();
			this.chunk = null;
			this.render({ state: "idle" });
		});

		emitter.on("batch-cancelled", () => {
			this.stopTicking();
			this.chunk = null;
			this.render({ state: "idle" });
		});

		emitter.on("batch-errored", (d) => {
			this.stopTicking();
			this.chunk = null;
			this.render({ state: "error", message: d.message });
		});

		emitter.on("dedup-started", (d) => {
			this.stopTicking();
			this.render({ state: "deduplicating", done: 0, total: d.total });
		});

		emitter.on("dedup-progress", (d) => {
			this.render({ state: "deduplicating", done: d.done, total: d.total });
		});
	}

	private renderIndexing(): void {
		this.render({
			state: "indexing",
			processed: this.processed,
			total: this.total,
			elapsedMs: Date.now() - this.batchStart,
			skipped: this.skipped,
			chunk: this.chunk ?? undefined,
		});
	}

	private startTicking(): void {
		this.stopTicking();
		this.tickTimer = setInterval(() => this.renderIndexing(), 1000);
		// Do not keep a Node test process alive because of this timer.
		(this.tickTimer as unknown as { unref?: () => void }).unref?.();
	}

	private stopTicking(): void {
		if (this.tickTimer !== null) {
			clearInterval(this.tickTimer);
			this.tickTimer = null;
		}
	}

	private render(state: StatusBarState): void {
		this.el.setText(formatIndexingLabel(state));
	}
}
