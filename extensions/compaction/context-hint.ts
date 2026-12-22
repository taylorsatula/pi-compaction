import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
	HINT_MESSAGE_TYPE,
	HINT_REPEAT_THRESHOLD_FLAG,
	HINT_THRESHOLD_FLAG,
	NO_HINT_FLAG,
} from "./identity.ts";
import { autocontinueEnabled } from "./tools.ts";

const DEFAULT_HINT_THRESHOLD = 70;
const DEFAULT_HINT_REPEAT_THRESHOLD = 85;

export function buildCheckpointHint(percent: number): string {
	return (
		`Context window notice: this session is at ~${Math.round(percent)}% of the context window. ` +
		"When you reach a good checkpoint moment, write durable memories, update your notes, " +
		"write a session handoff document, and call request_compaction. " +
		"You will resume from the handoff document after compaction. " +
		"Do not stop mid-edit or mid-tool-sequence; finish the current unit of work first."
	);
}

export function buildUrgentHint(percent: number): string {
	return (
		`Context window limit imminent: this session is at ~${Math.round(percent)}% of the context window. ` +
		"Finish up NOW, even if that means leaving a task unfinished across the compaction boundary. " +
		"Handle it by writing a detailed handoff of what is happening in this moment: the task in flight, " +
		"what is done, what remains, the exact next step, and the state of any uncommitted work, " +
		"so that resumption mid-task is successful. " +
		"Write durable memories, update your notes, then call request_compaction."
	);
}

function thresholdFlag(pi: ExtensionAPI, name: string, fallback: number): number {
	const raw = pi.getFlag(name);
	if (typeof raw !== "string" || raw.trim() === "") return fallback;
	const value = Number(raw);
	return Number.isFinite(value) && value > 0 && value <= 100 ? value : fallback;
}

function hintsEnabled(pi: ExtensionAPI): boolean {
	return pi.getFlag(NO_HINT_FLAG) !== true && autocontinueEnabled(pi);
}

function usagePercent(ctx: ExtensionContext): number | null {
	const usage = ctx.getContextUsage();
	return usage?.percent ?? null;
}

export function installContextHint(pi: ExtensionAPI): void {
	pi.registerFlag(HINT_THRESHOLD_FLAG, {
		description:
		"Context usage percent at which a one-time checkpoint hint is persisted into the session. " +
		"String-encoded number; invalid values fall back to 70.",
		type: "string",
		default: String(DEFAULT_HINT_THRESHOLD),
	});
	pi.registerFlag(HINT_REPEAT_THRESHOLD_FLAG, {
		description:
		"Context usage percent above which the checkpoint hint is injected into every LLM request. " +
		"String-encoded number; invalid values fall back to 85.",
		type: "string",
		default: String(DEFAULT_HINT_REPEAT_THRESHOLD),
	});
	pi.registerFlag(NO_HINT_FLAG, {
		description:
		"Disable the context-full checkpoint hints (both the one-time persisted hint and the per-request repeat).",
		type: "boolean",
		default: false,
	});

	let oneTimeHintInjected = false;

	// One-time persisted hint at the first threshold. turn_end is the detection point
	// (fires after the assistant message and tool results are persisted, before the next
	// LLM call). sendMessage with deliverAs "steer" queues the custom message for delivery
	// before the next provider request; when the session is idle it is stored without
	// starting a turn. The message persists in the session and participates in all later
	// context until compaction.
	pi.on("turn_end", async (_event, ctx) => {
		if (oneTimeHintInjected || !hintsEnabled(pi)) return;
		const percent = usagePercent(ctx);
		if (percent == null) return;
		const threshold = thresholdFlag(pi, HINT_THRESHOLD_FLAG, DEFAULT_HINT_THRESHOLD);
		if (percent < threshold) return;
		oneTimeHintInjected = true;
		pi.sendMessage(
			{
				customType: HINT_MESSAGE_TYPE,
				content: buildCheckpointHint(percent),
				display: false,
			},
			{ deliverAs: "steer" },
		);
	});

	// Repeat hint at the second threshold: appended to every LLM request while the
	// window is nearly full. Ephemeral (not persisted), so it cannot accumulate in
	// the session or leak into the compaction summary.
	pi.on("context", async (event, ctx) => {
		if (!hintsEnabled(pi)) return;
		const percent = usagePercent(ctx);
		if (percent == null) return;
		const repeatThreshold = thresholdFlag(pi, HINT_REPEAT_THRESHOLD_FLAG, DEFAULT_HINT_REPEAT_THRESHOLD);
		if (percent < repeatThreshold) return;
		return {
			messages: [
				...event.messages,
				{
					role: "custom" as const,
					customType: HINT_MESSAGE_TYPE,
					content: buildUrgentHint(percent),
					display: false,
					timestamp: Date.now(),
				},
			],
		};
	});

	// Re-arm the one-time hint after compaction (utilization drops, or stays high and
	// the model should be told again) and on session replacement.
	pi.on("session_before_compact", () => {
		oneTimeHintInjected = false;
	});
	pi.on("session_start", () => {
		oneTimeHintInjected = false;
	});
}
