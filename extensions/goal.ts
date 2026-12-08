/**
 * A goal that outlives one assistant turn.
 *
 * `/goal <text>` records the goal as a session entry and sends it as one instruction.
 * Pi would normally stop as soon as the model replies without a tool call, so the
 * `agent_before_settle` boundary appends a hidden reminder and asks for one more request
 * while the goal is active. The loop ends only when the model calls `finish_goal`, which
 * parks the goal in `review` for the user to approve - a model that gave up cannot close
 * it alone.
 *
 * The state lives in the transcript, not in a variable: every read replays the current
 * branch, so `/tree` navigation and resume restore the goal that branch actually has, and
 * an aborted run (Escape) skips the boundary hook, which pauses the goal instead of
 * re-arming it.
 */

import { Type } from "typebox";
import type { AgentToolResult, ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";

const ENTRY = "goal";
const TOOL = "finish_goal";
/** What the finish card is drawn from, so the card needs nothing but the tool result. */
interface FinishDetails {
	status: "review" | "none";
	goal?: string;
	summary?: string;
}

/** Continuations in a row without a tool call that end the loop: a talk-only model is stuck. */
const STALL_LIMIT = 2;
/** Continuations in one uninterrupted stretch, as a guard against a tool-calling loop. */
const STREAK_LIMIT = 60;

type Status = "active" | "paused" | "review" | "finished" | "abandoned";

interface Goal {
	status: Status;
	text: string;
	summary?: string;
	rejection?: string;
}

function readGoal(ctx: ExtensionContext): Goal | undefined {
	const branch = ctx.sessionManager.getBranch();
	for (let i = branch.length - 1; i >= 0; i -= 1) {
		const entry = branch[i] as { type?: string; customType?: string; data?: Goal };
		const data = entry.data;
		if (entry.type === "custom" && entry.customType === ENTRY && typeof data?.text === "string" && data.status) {
			return data;
		}
	}
	return undefined;
}

const BADGES: Partial<Record<Status, { color: "accent" | "warning" | "muted"; label: string }>> = {
	active: { color: "accent", label: "🎯 goal" },
	paused: { color: "muted", label: "⏸ goal paused" },
	review: { color: "warning", label: "🎯 goal · review" },
};

function describe(goal: Goal | undefined): string {
	if (!goal) return "No goal in this session. Start one with /goal <what to achieve>.";
	switch (goal.status) {
		case "active": {
			const rejection = goal.rejection ? `\n\nLast rejection: ${goal.rejection}` : "";
			return `🎯 ${goal.text}${rejection}\n/goal stop`;
		}
		case "paused":
			return `⏸ paused: ${goal.text}\n/goal reject · /goal stop`;
		case "review":
			return `🎯 awaiting your review: ${goal.text}\n\n${goal.summary ?? "(no summary)"}\n\n/goal approve · /goal reject [reason] · /goal stop`;
		case "finished":
			return `✔ finished: ${goal.text}`;
		case "abandoned":
			return `✕ abandoned: ${goal.text}`;
	}
}

const START = (text: string) =>
	`Goal: ${text}\n\n` +
	`Work on this goal until it is achieved. Keep going through the steps; do not stop to report ` +
	`progress. When - and only when - every requirement is met and you have verified it, call ` +
	`${TOOL} with a summary and the evidence for each requirement. Never call ${TOOL} while ` +
	`something still fails, and never call it to report partial progress. If you cannot continue ` +
	`without a decision only the user can make, say what you need and stop.`;

const CONTINUE = (text: string) =>
	`Goal still active: ${text}\n\n` +
	`Continue with the next unfinished step. Call ${TOOL} only once every requirement is met and ` +
	`verified. If you need a decision only the user can make, say what you need and stop.`;

const REJECT = (text: string, reason: string, status: "paused" | "review") => {
	const review = status === "review";
	const feedback = reason
		? `${review ? "The user rejected the previous result." : "The user asked to continue the paused goal."}\n\nFeedback:\n${reason}\n\n`
		: review
			? `The user rejected the previous result without additional feedback.\n\n`
			: `The user asked to continue the paused goal without additional feedback.\n\n`;
	return (
		`Goal still active: ${text}\n\n` +
		feedback +
		`Continue with the next unfinished step. Call ${TOOL} only once every requirement is met and ` +
		`verified. If you need a decision only the user can make, say what you need and stop.`
	);
};

export default function goal(pi: ExtensionAPI): void {
	/** Continuations since the last user prompt. */
	let streak = 0;
	/** Continuations since the last tool call in this stretch. */
	let stall = 0;
	/** Whether the running stretch has executed a tool. */
	let sawTool = false;

	function sync(ctx: ExtensionContext): Goal | undefined {
		const goal = readGoal(ctx);
		const active = pi.getActiveTools();
		const has = active.includes(TOOL);
		const wanted = goal?.status === "active";
		if (wanted && !has) pi.setActiveTools([...active, TOOL]);
		if (!wanted && has) pi.setActiveTools(active.filter((name) => name !== TOOL));

		if (ctx.hasUI) {
			const badge = goal ? BADGES[goal.status] : undefined;
			ctx.ui.setStatus(ENTRY, badge ? ctx.ui.theme.fg(badge.color, badge.label) : undefined);
		}
		return goal;
	}

	function write(ctx: ExtensionContext, next: Goal): Goal {
		pi.appendEntry(ENTRY, next);
		sync(ctx);
		return next;
	}

	function pause(ctx: ExtensionContext, reason: string): void {
		const goal = readGoal(ctx);
		if (!goal || goal.status !== "active") return;
		write(ctx, { ...goal, status: "paused" });
		if (ctx.hasUI) ctx.ui.notify(`Goal paused: ${reason}. /goal reject`, "warning");
	}

	pi.registerTool({
		name: TOOL,
		label: "Finish goal",
		description:
			"Report the active goal as done. Records your summary and hands the goal to the user for approval; it does not close the goal by itself.",
		promptSnippet: "Report the active goal complete, with a summary and the evidence for it",
		promptGuidelines: [
			`Call ${TOOL} only when every requirement of the active goal is met and verified, and put the evidence for each requirement in its summary.`,
			`Never call ${TOOL} while a test, check, or requirement of the goal still fails, and never call it to report progress.`,
		],
		parameters: Type.Object({
			summary: Type.String({
				description: "What you did, and the evidence that each requirement of the goal is met",
			}),
		}),
		defaultActive: false,
		async execute(_toolCallId, params, _signal, _onUpdate, ctx): Promise<AgentToolResult<FinishDetails>> {
			const goal = readGoal(ctx);
			if (!goal || goal.status !== "active") {
				return {
					content: [
						{
							type: "text" as const,
							text: `No goal is active, so ${TOOL} has no effect. Reply to the user instead.`,
						},
					],
					isError: true,
					details: { status: "none" },
				};
			}
			write(ctx, { status: "review", text: goal.text, summary: params.summary });
			if (ctx.hasUI) {
				ctx.ui.notify("Goal finished by the agent - awaiting your review. /goal approve or /goal reject [reason]", "info");
			}
			return {
				content: [
					{
						type: "text" as const,
						text: "Recorded. The goal now waits for the user's approval, so stop working on it and reply briefly.",
					},
				],
				details: { status: "review", goal: goal.text, summary: params.summary },
			};
		},
	});

	pi.registerCommand("goal", {
		description: "Start a goal that pi keeps working on: /goal <text> | approve | reject [reason] | stop",
		handler: async (args, ctx) => {
			const arg = args.trim();
			const goal = sync(ctx);
			const verb = arg.split(/\s+/, 1)[0].toLowerCase();
			const reason = arg.slice(verb.length).trim();

			if (!arg) {
				ctx.ui.notify(describe(goal), "info");
				return;
			}

			if (verb === "approve" || verb === "done") {
				if (!goal || goal.status !== "review") {
					ctx.ui.notify("Nothing is awaiting approval. /goal <text> starts one.", "warning");
					return;
				}
				write(ctx, { ...goal, status: "finished" });
				ctx.ui.notify("Goal approved and closed.", "info");
				return;
			}

			if (verb === "reject") {
				if (!goal || (goal.status !== "paused" && goal.status !== "review")) {
					ctx.ui.notify("Nothing to reject: the goal is not paused or in review.", "warning");
					return;
				}
				const resumed = write(ctx, {
					status: "active",
					text: goal.text,
					...(goal.summary ? { summary: goal.summary } : {}),
					...(reason ? { rejection: reason } : {}),
				});
				streak = 0;
				stall = 0;
				pi.sendMessage(
					{ customType: "goal-reject", content: REJECT(resumed.text, reason, goal.status), display: true },
					{ triggerTurn: true },
				);
				return;
			}

			if (verb === "stop" || verb === "abandon") {
				if (!goal) {
					ctx.ui.notify("No goal to stop.", "warning");
					return;
				}
				write(ctx, { ...goal, status: "abandoned" });
				ctx.ui.notify("Goal abandoned.", "info");
				return;
			}

			streak = 0;
			stall = 0;
			const started = write(ctx, { status: "active", text: arg });
			pi.sendMessage(
				{ customType: "goal-start", content: START(started.text), display: true },
				{ triggerTurn: true },
			);
		},
	});

	// The finish report is drawn as a card in Pi Web, and `outcome` is what keeps the page from
	// folding that report away with the steps that produced it (pi-web ADR 0008). The pi CLI
	// hears no such message and shows the plain tool result.
	pi.events.emit("pi-web/v1/tool-card", { tool: TOOL, entry: "./web/finish-goal.ts", outcome: true });

	pi.on("session_start", async (_event, ctx) => {
		sync(ctx);
	});
	pi.on("session_tree", async (_event, ctx) => {
		sync(ctx);
	});

	pi.on("input", async () => {
		streak = 0;
		stall = 0;
	});

	pi.on("agent_start", async () => {
		sawTool = false;
	});

	pi.on("message_end", async (event) => {
		if (event.message.role === "toolResult") sawTool = true;
	});

	pi.on("agent_settled", async (event, ctx) => {
		if (!event.aborted) return;
		pause(ctx, "the run was interrupted");
	});

	pi.on("agent_before_settle", async (event, ctx) => {
		const goal = sync(ctx);
		if (!goal || goal.status !== "active") return;

		stall = sawTool ? 0 : stall + 1;
		streak += 1;
		if (stall >= STALL_LIMIT) {
			pause(ctx, "the agent stopped making progress");
			return;
		}
		if (streak > STREAK_LIMIT) {
			pause(ctx, "it ran too long without finishing");
			return;
		}

		return {
			entries: [
				...event.entries,
				{ type: "custom_message", customType: "goal-continue", content: CONTINUE(goal.text), display: false },
			],
			continue: true,
		};
	});
}
