// Answers of contracts/openapi/policy.yaml for the sales state.
export const stepKeys = [
	"product",
	"sales_policy",
	"bot",
	"chat",
	"question_test",
	"order_test",
] as const;
export type StepKey = (typeof stepKeys)[number];
type Step = {
	key: StepKey;
	status: string;
	issues: { code: string; path: string }[];
	required_for: string[];
};
export type State = "draft" | "inquiries_only" | "live" | "paused";

export function salesState({
	version = 0,
	state = "live" as State,
	path = "direct",
	/** Steps that work. All of them by default. */
	ready = [...stepKeys] as StepKey[],
	changed = {} as Partial<Record<StepKey, Partial<Step>>>,
	work = {} as Partial<
		Record<"orders" | "deliveries" | "offers" | "questions", number>
	>,
	hidden = [] as string[],
	consultation = true,
	/** The reason why the messages do not work. */
	silent = "",
} = {}) {
	const quote = path === "quote";
	const needed: Record<StepKey, string[]> = {
		product: ["inquiries_only", "live"],
		sales_policy: ["live"],
		bot: ["inquiries_only", "live"],
		chat: quote ? ["inquiries_only", "live"] : ["inquiries_only"],
		question_test: [],
		order_test: [],
	};
	const steps: Step[] = stepKeys.map((key) => ({
		key,
		status:
			key === "chat"
				? silent
					? "unavailable"
					: "ready"
				: ready.includes(key)
					? "ready"
					: "todo",
		issues: [],
		required_for: needed[key],
		...changed[key],
	}));
	const missing = (target: string) =>
		steps
			.filter((s) => s.status !== "ready" && s.required_for.includes(target))
			.map(({ key }) => key);
	const open_work = {
		orders: 0,
		deliveries: 0,
		offers: 0,
		questions: 0,
		...work,
	};
	const works = !missing("live").length;
	const asks =
		state === "inquiries_only" || (state === "live" && (consultation || quote));
	return {
		version,
		state,
		path,
		accepts: {
			inquiries: asks && !silent,
			offers: state === "live" && quote && works,
			orders: state === "live" && !quote && works,
		},
		questions: {
			status: !asks ? "closed" : silent ? "unavailable" : "open",
			issue: asks ? silent : "",
		},
		steps,
		missing: {
			inquiries_only: missing("inquiries_only"),
			live: missing("live"),
		},
		// No feature checks it yet, so the server always names it.
		unchecked: ["seller_terms"],
		open_work,
		sections: [
			["inventory", null, 0],
			["reservations", null, 0],
			["messages", consultation || quote, open_work.questions],
			["delivery", false, open_work.deliveries],
		].map(([key, new_work, open]) => ({
			key,
			hidden: hidden.includes(String(key)),
			new_work,
			open,
		})),
	};
}
