import { describe, expect, test } from "bun:test";
import goal from "../extensions/goal.ts";

interface Entry {
	type: string;
	customType?: string;
	data?: unknown;
}

/** Just enough of ExtensionAPI and ExtensionContext to run the extension's own logic. */
function harness() {
	const entries: Entry[] = [];
	const handlers = new Map<string, (event: any, ctx: any) => any>();
	const tools = new Map<string, any>();
	const commands = new Map<string, any>();
	const sent: { content: string; display: boolean; options: any }[] = [];
	const notices: string[] = [];
	const emitted: { channel: string; data: unknown }[] = [];
	let active = ["read", "bash"];

	const pi: any = {
		registerTool: (tool: any) => tools.set(tool.name, tool),
		registerCommand: (name: string, command: any) => commands.set(name, command),
		on: (event: string, handler: any) => handlers.set(event, handler),
		getActiveTools: () => [...active],
		// pi's own event bus: Pi Web hears it, the pi CLI ignores it.
		events: { emit: (channel: string, data: unknown) => emitted.push({ channel, data }) },
		setActiveTools: (names: string[]) => {
			active = names;
		},
		appendEntry: (customType: string, data: unknown) => entries.push({ type: "custom", customType, data }),
		sendMessage: (message: any, options: any) => sent.push({ content: message.content, display: message.display, options }),
	};

	const ctx: any = {
		hasUI: false,
		sessionManager: { getBranch: () => entries },
		ui: { notify: (text: string) => notices.push(text), setStatus: () => {} },
	};

	const fire = (event: string, payload: any = {}) => handlers.get(event)?.({ type: event, entries: [], ...payload }, ctx);
	const goalCommand = (args: string) => commands.get("goal").handler(args, ctx);
	const finish = (summary = "done") => tools.get("finish_goal").execute("call", { summary }, undefined, undefined, ctx);

	return { pi, entries, handlers, tools, commands, sent, notices, emitted, ctx, fire, goalCommand, finish, active: () => active, start: () => goal(pi) };
}

describe("pi-goal", () => {
	test("starts a goal, sends it once, and activates finish_goal", async () => {
		const h = harness();
		h.start();
		await h.goalCommand("fix the failing tests");

		expect(h.entries.at(-1)?.data).toEqual({ status: "active", text: "fix the failing tests" });
		expect(h.sent).toHaveLength(1);
		expect(h.sent[0].content).toContain("fix the failing tests");
		expect(h.sent[0].options.triggerTurn).toBe(true);
		expect(h.active()).toContain("finish_goal");
	});

	test("asks for one more request while the goal is active", async () => {
		const h = harness();
		h.start();
		await h.goalCommand("fix the failing tests");
		await h.fire("agent_start");
		await h.fire("message_end", { message: { role: "toolResult" } });

		const result = await h.fire("agent_before_settle", { context: { canContinue: true } });
		expect(result.continue).toBe(true);
		const draft = result.entries.at(-1);
		expect(draft.type).toBe("custom_message");
		expect(draft.display).toBe(false);
		expect(draft.content).toContain("Goal still active: fix the failing tests");
	});

	test("finish_goal parks the goal in review and the loop stops", async () => {
		const h = harness();
		h.start();
		await h.goalCommand("ship it");
		await h.fire("agent_start");
		await h.fire("message_end", { message: { role: "toolResult" } });

		const result = await h.finish("all tests pass");
		expect(result.isError).toBeUndefined();
		expect(h.entries.at(-1)?.data).toEqual({ status: "review", text: "ship it", summary: "all tests pass" });
		expect(h.active()).not.toContain("finish_goal");
		expect(await h.fire("agent_before_settle", { context: { canContinue: true } })).toBeUndefined();

		await h.goalCommand("approve");
		expect(h.entries.at(-1)?.data).toEqual({ status: "finished", text: "ship it", summary: "all tests pass" });
	});

	test("finish_goal is refused without an active goal", async () => {
		const h = harness();
		h.start();
		const result = await h.finish();
		expect(result.isError).toBe(true);
		expect(h.entries).toHaveLength(0);
	});

	test("an aborted run pauses the goal instead of re-arming it", async () => {
		const h = harness();
		h.start();
		await h.goalCommand("ship it");
		await h.fire("agent_settled", { aborted: true });

		expect(h.entries.at(-1)?.data).toEqual({ status: "paused", text: "ship it" });
		expect(h.active()).not.toContain("finish_goal");
		expect(await h.fire("agent_before_settle", { context: { canContinue: true } })).toBeUndefined();
	});

	test("reject without a reason takes a paused goal back to work", async () => {
		const h = harness();
		h.start();
		await h.goalCommand("ship it");
		await h.fire("agent_settled", { aborted: true });
		await h.goalCommand("reject");

		expect(h.entries.at(-1)?.data).toMatchObject({ status: "active", text: "ship it" });
		expect(h.active()).toContain("finish_goal");
		expect(h.sent.at(-1)?.content).toContain("without additional feedback");
		expect(h.sent.at(-1)?.options.triggerTurn).toBe(true);
	});

	test("reject without a reason returns a reviewed goal to work", async () => {
		const h = harness();
		h.start();
		await h.goalCommand("ship it");
		await h.finish("all tests pass");

		await h.goalCommand("reject");

		expect(h.entries.at(-1)?.data).toMatchObject({ status: "active", text: "ship it" });
		expect(h.sent.at(-1)?.content).toContain("rejected the previous result without additional feedback");
		expect(h.sent.at(-1)?.options.triggerTurn).toBe(true);
	});

	test("reject sends the user's reason back to a goal in review", async () => {
		const h = harness();
		h.start();
		await h.goalCommand("ship it");
		await h.finish("all tests pass");

		await h.goalCommand("reject the migration still loses data");

		expect(h.entries.at(-1)?.data).toMatchObject({
			status: "active",
			text: "ship it",
			summary: "all tests pass",
			rejection: "the migration still loses data",
		});
		expect(h.active()).toContain("finish_goal");
		expect(h.sent.at(-1)?.content).toContain("The user rejected the previous result.");
		expect(h.sent.at(-1)?.content).toContain("the migration still loses data");
		expect(h.sent.at(-1)?.display).toBe(true);
		expect(h.sent.at(-1)?.options.triggerTurn).toBe(true);

		await h.goalCommand("");
		expect(h.notices.at(-1)).toContain("Last rejection: the migration still loses data");
	});

	test("a steady run reaches the streak ceiling and pauses", async () => {
		const h = harness();
		h.start();
		await h.goalCommand("ship it");
		for (let i = 0; i < 61; i += 1) {
			await h.fire("agent_start");
			await h.fire("message_end", { message: { role: "toolResult" } });
			await h.fire("agent_before_settle", { context: { canContinue: true } });
		}
		expect(h.entries.at(-1)?.data).toMatchObject({ status: "paused" });
	});

	test("two talk-only settle boundaries pause the goal", async () => {
		const h = harness();
		h.start();
		await h.goalCommand("ship it");
		await h.fire("agent_start");
		await h.fire("agent_before_settle", { context: { canContinue: true } });
		await h.fire("agent_start");
		expect(await h.fire("agent_before_settle", { context: { canContinue: true } })).toBeUndefined();
		expect(h.entries.at(-1)?.data).toMatchObject({ status: "paused" });
	});

	test("a new user prompt clears the stall count", async () => {
		const h = harness();
		h.start();
		await h.goalCommand("ship it");
		await h.fire("agent_start");
		await h.fire("agent_before_settle", { context: { canContinue: true } });
		await h.fire("input");
		await h.fire("agent_start");
		const result = await h.fire("agent_before_settle", { context: { canContinue: true } });
		expect(result?.continue).toBe(true);
	});

	test("state follows the branch, not a variable", async () => {
		const h = harness();
		h.start();
		await h.goalCommand("ship it");
		const started = h.entries.at(-1);
		await h.fire("agent_start");
		await h.fire("message_end", { message: { role: "toolResult" } });
		await h.finish();

		// Navigate to a branch before the goal was created.
		h.entries.splice(h.entries.indexOf(started!), 1);
		h.entries.length = 0;
		await h.fire("session_tree");
		expect(await h.fire("agent_before_settle", { context: { canContinue: true } })).toBeUndefined();
		expect(h.active()).not.toContain("finish_goal");
	});

	test("an active goal continues regardless of the pre-draft boundary context", async () => {
		const h = harness();
		h.start();
		await h.goalCommand("ship it");

		const result = await h.fire("agent_before_settle", { context: { canContinue: false } });
		expect(result.continue).toBe(true);
		expect(result.entries.at(-1)).toMatchObject({ type: "custom_message", customType: "goal-continue" });

		await h.finish();
		expect(await h.fire("agent_before_settle", { context: { canContinue: false } })).toBeUndefined();
	});

	test("the report is registered as a card Pi Web keeps out of the folded workings", async () => {
		const h = harness();
		h.start();
		expect(h.emitted).toEqual([
			{ channel: "pi-web/v1/tool-card", data: { tool: "finish_goal", entry: "./web/finish-goal.ts", outcome: true } },
		]);
	});

	test("the recorded result carries what the card is drawn from", async () => {
		const h = harness();
		h.start();
		await h.goalCommand("ship it");
		const summary = "all tests pass\n- bun test: 12 pass, 0 fail";
		expect((await h.finish(summary)).details).toEqual({ status: "review", goal: "ship it", summary });
	});

	test("a refused finish records a report of its own kind", async () => {
		const h = harness();
		h.start();
		expect((await h.finish()).details).toEqual({ status: "none" });
	});
});
