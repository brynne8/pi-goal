// finish_goal's card for Pi Web (ADR 0008). One self-contained module — the frame resolves no
// imports — drawn with the app's own theme variables, which the frame already carries.
// Erasable TypeScript only, and nothing newer than old Safari (16.2) parses.

type Details = { status?: "review" | "none"; goal?: string; summary?: string };

type Card = {
	el: HTMLElement;
	tool: {
		toolCallId: string;
		args: { summary?: string } | undefined;
		status: "running" | "done" | "error";
		result?: { content?: unknown; details?: unknown };
	};
};

const CSS = `
.goal-card { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.head { display: flex; gap: 8px; align-items: baseline; font-weight: 600; color: var(--success, var(--accent)); }
.head .goal { color: var(--text); font-weight: 600; overflow-wrap: anywhere; }
.report { margin: 0; padding: 8px 10px; border-left: 2px solid var(--border); background: var(--bg); color: var(--text);
  font: inherit; font-size: 12px; line-height: 1.5; white-space: pre-wrap; overflow-wrap: break-word; max-height: 340px; overflow: auto; }
.hint { display: flex; gap: 6px; align-items: baseline; flex-wrap: wrap; color: var(--text-dim); font-size: 11px; }
.hint code { font-family: ui-monospace, "SF Mono", Menlo, Consolas, var(--font-mono); font-size: 11px; color: var(--text-muted);
  border: 1px solid var(--border); border-radius: 4px; padding: 0 4px; background: var(--bg-panel); }
.hint .approve { color: var(--success, var(--accent)); }
.muted { color: var(--text-muted); }
.fail .head { color: var(--danger, var(--warning)); }
`;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
	const node = document.createElement(tag);
	if (className) node.className = className;
	if (text !== undefined) node.textContent = text;
	return node;
}

function textOf(result: { content?: unknown } | undefined): string {
	const content = result?.content;
	if (!Array.isArray(content)) return "";
	return content
		.filter((block) => block && typeof block === "object" && (block as { type?: string }).type === "text")
		.map((block) => String((block as { text?: unknown }).text ?? ""))
		.join("\n")
		.trim();
}

export default function finishGoalCard(card: Card) {
	const style = document.createElement("style");
	style.textContent = CSS;
	document.head.append(style);

	function render(): void {
		const result = card.tool.result;
		const details = (result?.details ?? {}) as Details;
		const reported = details.summary || textOf(result) || (card.tool.args?.summary ?? "");

		if (result && details.status !== "review") {
			const root = el("div", "goal-card fail");
			root.append(el("div", "head", "🎯 Nothing to finish"), el("div", "muted", textOf(result) || "No goal was active, so nothing was recorded."));
			card.el.replaceChildren(root);
			return;
		}

		const root = el("div", "goal-card");
		const head = el("div", "head");
		head.append(el("span", undefined, result ? "🎯 Goal complete — awaiting your review" : "🎯 Reporting the result"));
		root.append(head);

		if (details.goal) root.append(el("div", "goal", details.goal));

		if (reported) {
			const report = el("pre", "report");
			report.textContent = reported;
			root.append(report);
		} else {
			root.append(el("div", "muted", "The model gave no summary."));
		}

		if (result) {
			const hint = el("div", "hint");
			hint.append(
				el("span", undefined, "Accept it:"),
				el("code", "approve", "/goal approve"),
				el("span", undefined, "· Send it back with what is missing:"),
				el("code", undefined, "/goal reject <reason>"),
			);
			root.append(hint);
		}

		card.el.replaceChildren(root);
	}

	render();
	return { update: () => render(), dispose: () => style.remove() };
}
