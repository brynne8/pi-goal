/**
 * The Pi Web card, rendered for real.
 *
 * The card is one self-contained module Pi Web reads as TypeScript with its types stripped and
 * runs in a sandboxed frame. Nothing imports it, so nothing would notice if it stopped being a
 * function or dropped a line of the report. Pi Web has no DOM test bed, so the few element
 * methods the frame answers are stood in for here, and the module is loaded the way the browser
 * gets it: through Node's type stripper.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import nodeModule from "node:module";

const CARD_PATH = "web/finish-goal.ts";

/**
 * The card as the frame receives it: types stripped and nothing else. Pi Web prefers Node's
 * stripper, which refuses syntax it cannot erase, and falls back to Bun's transpiler; this is
 * the same split, so a card that loads here loads there.
 */
const strip: (source: string) => string =
	typeof (nodeModule as { stripTypeScriptTypes?: unknown }).stripTypeScriptTypes === "function"
		? (source) => (nodeModule as unknown as { stripTypeScriptTypes(s: string, o: { mode: "strip" }): string })
			.stripTypeScriptTypes(source, { mode: "strip" })
		: (source) => new Bun.Transpiler({ loader: "ts" }).transformSync(source);

interface FakeEl {
	tag: string;
	className: string;
	textContent: string;
	children: FakeEl[];
	append(...nodes: FakeEl[]): void;
	replaceChildren(...nodes: FakeEl[]): void;
	remove(): void;
}

function makeElement(tag: string): FakeEl {
	const el: FakeEl = {
		tag,
		className: "",
		textContent: "",
		children: [],
		append(...nodes: FakeEl[]) {
			this.children.push(...nodes);
		},
		replaceChildren(...nodes: FakeEl[]) {
			this.children = [...nodes];
		},
		remove() {},
	};
	return el;
}

/** The frame's `document`: the module only ever creates elements and swaps its own subtree. */
function installFakeDom(): void {
	(globalThis as unknown as { document: unknown }).document = {
		createElement: makeElement,
		head: makeElement("head"),
	};
}

function linesOf(el: FakeEl, out: string[] = []): string {
	if (el.textContent) out.push(el.textContent);
	for (const child of el.children) linesOf(child, out);
	return out.join("\n");
}

async function loadCard() {
	const code = strip(readFileSync(CARD_PATH, "utf8"));
	const url = `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`;
	return (await import(url)).default as (card: unknown) => { update(): void; dispose(): void };
}

describe("the Pi Web finish card", () => {
	test("it is one self-contained module the frame can import", async () => {
		const source = readFileSync(CARD_PATH, "utf8");
		expect(source).not.toMatch(/^\s*import\s/m);
		expect(typeof (await loadCard())).toBe("function");
	});

	test("it shows the goal, the whole report, and what to do next", async () => {
		installFakeDom();
		const card = await loadCard();
		const el = makeElement("div");
		const summary = "all tests pass\n\n- bun test: 34 pass, 0 fail\n- the migration test round-trips";
		const view = card({
			el,
			tool: {
				toolCallId: "call-1",
				args: { summary },
				status: "done",
				result: {
					content: [{ type: "text", text: "Recorded." }],
					details: { status: "review", goal: "make the failing tests pass", summary },
				},
			},
		});

		const lines = linesOf(el);
		expect(lines).toContain("awaiting your review");
		expect(lines).toContain("make the failing tests pass");
		expect(lines).toContain("34 pass, 0 fail");
		expect(lines).toContain("the migration test round-trips");
		expect(lines).toContain("/goal approve");
		expect(lines).toContain("/goal reject");

		// The frame calls `update` when the status or the theme changes: the report is still the
		// whole report afterwards, and nothing was drawn twice.
		view.update();
		expect(linesOf(el)).toBe(lines);
		view.dispose();
	});

	test("a report with no goal behind it says so instead of pretending", async () => {
		installFakeDom();
		const card = await loadCard();
		const el = makeElement("div");
		card({
			el,
			tool: {
				toolCallId: "call-2",
				args: { summary: "x" },
				status: "error",
				result: { content: [{ type: "text", text: "No goal is active." }], details: { status: "none" } },
			},
		});
		const lines = linesOf(el);
		expect(lines).toContain("No goal is active.");
		expect(lines).not.toContain("/goal approve");
	});

	test("a call still running is not yet a verdict", async () => {
		installFakeDom();
		const card = await loadCard();
		const el = makeElement("div");
		card({ el, tool: { toolCallId: "call-3", args: { summary: "working" }, status: "running" } });
		const lines = linesOf(el);
		expect(lines).toContain("Reporting the result");
		expect(lines).not.toContain("awaiting your review");
		expect(lines).not.toContain("/goal approve");
	});
});
