import type { BrowserContext, Page } from "@playwright/test";
import {
	type Call,
	origin,
	type Product,
	serve as serveProducts,
	shirt,
	store as id,
} from "./product-api";
import { salesState, type State, type StepKey } from "./sales-mock";

export { origin } from "./product-api";
type Answers = Record<string, string | boolean>;
type Terms = {
	path: string;
	consultation: boolean;
	pickup: boolean;
	delivery: boolean;
	payments: object[];
};
const stepNames = ["store", "product", "sales", "telegram"] as const;
const owner = [
	"store.read",
	"store.settings_update",
	"store.sales_manage",
	"store.bot_manage",
	"catalog.read",
	"catalog.write",
	"inventory.read",
	"inventory.adjust",
	"media.write",
	"order.read",
	"chat.read",
	"finance.settings",
];
export const bot = {
	bot_id: "7123456789",
	username: "atlas_bot",
	app_url: "",
	has_main_app: true,
	version: 1,
	photo_url: "",
	synced_at: "2026-12-24T10:00:00Z" as string | null,
	sync_error: "",
	retry_at: null,
	pending: [] as string[],
};
export const ready: Terms = {
	path: "direct",
	consultation: false,
	pickup: true,
	delivery: false,
	payments: [
		{
			method: "cash",
			timing: "receipt",
			percent: null,
			amount_minor: null,
			fulfillments: ["pickup"],
		},
	],
};
const complete = {
	industry: "clothing",
	preparation: "ready",
	purchase: "self",
};
const other = {
	organization_id: "org-b",
	store_id: "b",
	name: "Bahor",
	slug: "bahor",
	active: true,
	role: "seller",
	launched: true,
	permissions: ["order.read", "catalog.read"],
};

type Typed = Record<
	(typeof stepNames)[number],
	{ version: number; values: Record<string, unknown> }
>;
export const draftKey = "00000000-1870-4000-8000-0000000000aa";
const emptyDraft = () =>
	Object.fromEntries(
		stepNames.map((step) => [step, { version: 0, values: {} }]),
	) as Typed;

/** A server with an account that has no store. */
export const fresh = () => ({
	name: "",
	version: 0,
	answers: {} as Answers,
	done: false,
	/** The API of a store older than the flow has no setup. */
	guided: true,
	launched: false,
	state: "draft" as State,
	/** The deployment gives each store an address. */
	domain: false,
	addressSet: false,
	slug: "store-draft",
	products: [] as Product[],
	terms: null as Terms | null,
	active: false,
	settings: 1,
	storefront: {} as Record<string, unknown>,
	deliveryRate: {
		kind: "unset" as "unset" | "flat" | "advanced",
		revision: "a".repeat(64),
		amount_minor: undefined as string | undefined,
	},
	bot: null as typeof bot | null,
	managed: false,
	/** Conditions of the launch that the owner completed in Telegram. */
	tested: false,
	/** Stores where the account is an employee. */
	jobs: [] as (typeof other)[],
	/** The role in the main store. */
	role: "owner",
	created: [] as { body: unknown; key?: string }[],
	saved: [] as Answers[],
	/** The language of each saved answer. */
	locales: [] as string[],
	finished: 0,
	launches: [] as unknown[],
	/** Statuses of the next writes. "lost" saves and loses the answer. */
	replies: [] as (number | "lost")[],
	refusal: undefined as [number, string] | undefined,
	/** The typed values of the account, and then of its store. */
	typed: emptyDraft(),
	/** Statuses of the next saves of the draft. "lost" saves and loses the answer. */
	draftReplies: [] as (number | "lost")[],
	/** Every saved section with its values. */
	drafts: [] as { section: string; values: object }[],
	requests: new Map<string, { raw: string; id: string }>(),
	receipts: new Map<string, string>(),
	/** Runs after a request of the product API. "lost" drops its answer. */
	after: undefined as ((call: Call) => "lost" | undefined) | undefined,
	errors: [] as string[],
});
export type Server = ReturnType<typeof fresh>;
export const job = (change: Partial<typeof other> = {}) => ({
	...other,
	...change,
});

/** A draft that already has everything before this step. */
export function draft(
	step: (typeof stepNames)[number] | "launch",
	change: Partial<Server> = {},
): Server {
	const at = step === "launch" ? 4 : stepNames.indexOf(step);
	return {
		...fresh(),
		name: "Atlas",
		version: 3,
		answers: at > 0 ? { ...complete } : { industry: "clothing" },
		done: at > 0,
		products: at > 1 ? [shirt()] : [],
		terms:
			at > 2
				? ready
				: at > 0
					? { ...ready, pickup: false, payments: [] }
					: null,
		active: at > 2,
		storefront:
			at > 2
				? { pickup_address: "Chilonzor 9", pickup_hours: "9:00–20:00" }
				: {},
		bot: at > 3 ? bot : null,
		...change,
	};
}

/** The rules of internal/commerce/setup/steps.go. database/launch_test.go checks the real ones. */
function stepsOf(s: Server) {
	const about = ["industry", "preparation", "purchase"]
		.filter((key) => !s.answers[key])
		.map((key) => `${key.toUpperCase()}_REQUIRED`);
	if (!about.length && !s.done) about.push("FINISH_REQUIRED");
	const listed = s.products.filter(({ status }) => status !== "archived");
	const sold = listed.find(({ status }) => status === "published");
	const issues = {
		store: about,
		product: sold
			? []
			: [listed.length ? "PRODUCT_NOT_ON_SALE" : "PRODUCT_REQUIRED"],
		sales: s.active ? [] : ["FULFILLMENT_REQUIRED"],
		telegram: !s.bot
			? ["BOT_REQUIRED"]
			: s.bot.synced_at &&
					!s.bot.sync_error &&
					!s.bot.pending.includes("webhook") &&
					!s.bot.pending.includes("menu")
				? []
				: ["BOT_NOT_CONNECTED"],
	};
	if (s.domain && !s.addressSet) issues.telegram.push("ADDRESS_REQUIRED");
	return stepNames.map((key) => ({
		key,
		ready: !issues[key].length,
		issues: issues[key],
		...(key === "product" &&
			listed.length && { product_id: (sold ?? listed[0]).id }),
	}));
}

/** The API of one account. Two pages with one server are two devices. */
export async function serve(page: Page, s: Server) {
	const { errors } = await serveProducts(page, {
		permissions: owner,
		products: s.products,
		requests: s.requests,
		receipts: s.receipts,
		after: (call) => s.after?.(call),
	});
	s.errors = errors;
	await page.route(`${origin}/api/v1/**`, async (route) => {
		const request = route.request();
		const url = new URL(request.url());
		const name = url.pathname.slice("/api/v1/".length);
		const write = request.method() !== "GET";
		const body = write && request.postData() ? request.postDataJSON() : {};
		if (name.startsWith("auth/")) return route.fulfill({ status: 204 });
		const own = name.replace(`stores/${id}/`, "");
		const mine = [
			"organizations",
			"store",
			"setup",
			"setup/finish",
			"onboarding/v2",
			"settings",
			"sales-state/v2",
			"dashboard",
		];
		const refuse = (status: number, code: string) =>
			route.fulfill({ status, json: { error: { code } } });
		const reply = write && mine.includes(own) ? s.replies.shift() : undefined;
		if (typeof reply === "number") return route.fulfill({ status: reply });
		const answer = (json: object, status = 200) =>
			reply === "lost" ? route.abort() : route.fulfill({ status, json });
		const steps = stepsOf(s);
		const setup = () => {
			const now = stepsOf(s);
			return {
				version: s.version,
				answers: s.answers,
				completed_at: s.done ? "2026-12-24T10:00:00Z" : null,
				launched_at: s.launched ? "2026-12-25T10:00:00Z" : null,
				step: s.launched
					? null
					: (now.find(({ ready }) => !ready)?.key ?? "telegram"),
				steps: now,
			};
		};
		if (name === "stores")
			return route.fulfill({
				json: {
					stores: [
						...s.jobs.map((item) => ({ ...item, active: !s.name })),
						...(s.name
							? [
									{
										store_id: id,
										organization_id: "org",
										name: s.name,
										slug: s.slug,
										active: true,
										role: s.role,
										launched: s.launched || !s.guided,
										...(s.guided && { setup: s.done ? "done" : "pending" }),
										permissions: owner,
									},
								]
							: []),
					],
				},
			});
		// The rules of internal/commerce/setup/draft.go. database/opening_draft_test.go checks the real ones.
		if (name === "setup/draft" || own === "setup/draft") {
			const account = name === "setup/draft";
			let lost = false;
			if (write) {
				const next = s.draftReplies.shift();
				if (typeof next === "number") return route.fulfill({ status: next });
				lost = next === "lost";
				if (account && s.name) return refuse(409, "STORE_LIMIT");
				if (s.launched) return refuse(409, "SETUP_COMPLETED");
				if (/\d{5,}:[\w-]{30,}/.test(request.postData() ?? ""))
					return refuse(422, "INVALID_FIELD");
				const { section, expected_version: expected, values } = body;
				const step = section as keyof Typed;
				const now = s.typed[step];
				const same = JSON.stringify(now.values) === JSON.stringify(values);
				if (!(same && now.version >= expected)) {
					if (now.version !== expected) return refuse(409, "STALE_DRAFT");
					s.typed[step] = { version: expected + 1, values };
					s.drafts.push({ section, values });
				}
			}
			if (lost) return route.abort();
			const used = account && s.name ? emptyDraft() : s.typed;
			const made = s.requests.get(String(used.product.values.request_key));
			return route.fulfill({
				json: {
					...(account && !s.name && used.store.version && { key: draftKey }),
					sections: {
						...used,
						product: { ...used.product, ...(made && { product_id: made.id }) },
					},
				},
			});
		}
		if (name === "organizations") {
			s.created.push({ body, key: request.headers()["idempotency-key"] });
			if (!s.name) {
				const { name: _, industry, ...rest } = s.typed.store.values;
				s.typed.store = { version: s.typed.store.version + 1, values: rest };
				s.name = body.name;
				s.version = 1;
				s.answers = { industry: body.industry };
			}
			return answer({ organization_id: "org", store_id: id }, 201);
		}
		if (name === "store" && write) {
			s.name = body.name;
			return answer({ store_id: id, name: s.name });
		}
		if (own === "setup" && !s.guided) return refuse(404, "NOT_FOUND");
		if (own === "setup" && write) {
			if (JSON.stringify(body.answers) !== JSON.stringify(s.answers)) {
				if (s.launched) return refuse(409, "SETUP_COMPLETED");
				if (body.expected_version !== s.version)
					return refuse(409, "STALE_SETUP");
				s.version++;
				s.answers = body.answers;
				s.saved.push(body.answers);
				s.locales.push(body.locale);
			}
			return answer(setup());
		}
		if (own === "setup") return route.fulfill({ json: setup() });
		if (own === "setup/finish") {
			s.finished++;
			s.done = true;
			s.terms = {
				...ready,
				path: s.answers.purchase === "quote" ? "quote" : "direct",
				consultation: s.answers.purchase !== "self",
				pickup: false,
				payments: [],
			};
			return answer(setup());
		}
		if (own === "onboarding/v2") {
			if (write) {
				s.slug = body.slug;
				s.addressSet = true;
			}
			const slug = url.searchParams.get("slug");
			const suggestion = "atlas-market";
			const free = slug === suggestion || slug === suggestion + "-2";
			return answer({
				enabled: s.domain,
				required: s.domain,
				domain: s.domain ? "example.org" : "",
				slug: s.slug,
				suggested: suggestion,
				address_set: s.addressSet,
				complete: s.launched,
				skipped: false,
				alternatives: slug && !free ? [suggestion + "-2"] : [],
				...(slug !== null && {
					available: free,
					availability: free
						? "available"
						: slug === "admin"
							? "invalid"
							: "taken",
				}),
				bot_ready: !!steps[3].ready,
				main_app: !!s.bot?.has_main_app,
				...(s.state === "live" && steps[3].ready && s.bot
					? {
							public_url:
								s.domain && s.addressSet
									? `https://${s.slug}.example.org`
									: `https://t.me/${s.bot.username}${s.bot.has_main_app ? "?startapp=" + s.slug : ""}`,
						}
					: {}),
			});
		}
		if (own === "settings") {
			if (write) {
				if (body.expected_version !== s.settings)
					return refuse(409, "STALE_CONFIG");
				s.settings++;
				s.storefront = body.layers.storefront;
			}
			return answer({
				version: s.settings,
				layers: { storefront: s.storefront },
			});
		}
		if (own.startsWith("sales-policy/v2")) {
			if (own.endsWith("/delivery-rate")) {
				if (body.expected_revision !== s.deliveryRate.revision)
					return refuse(409, "STALE_DELIVERY_RATE");
				if (s.deliveryRate.kind === "advanced")
					return refuse(409, "ADVANCED_DELIVERY_RATE");
				s.deliveryRate = {
					kind: "flat",
					revision: "b".repeat(64),
					amount_minor: body.amount_minor,
				};
			}
			if (own.endsWith("/draft")) {
				s.terms = body.terms;
				s.active = false;
			}
			if (own.endsWith("/activate")) s.active = true;
			const terms = s.terms;
			const saved = terms && {
				version: 1,
				terms,
				issues:
					terms.pickup || terms.delivery
						? []
						: [{ code: "FULFILLMENT_REQUIRED", path: "terms.pickup" }],
			};
			return route.fulfill({
				json: {
					version: 1,
					active: s.active ? saved : null,
					draft: s.active ? null : saved,
					choices: {
						delivery: s.deliveryRate.kind !== "unset",
						delivery_rate: s.deliveryRate,
						payments: [
							{ method: "cash", on_receipt: true, prepaid: false, issue: "" },
							{
								method: "transfer",
								on_receipt: false,
								prepaid: true,
								issue: "METHOD_OFF",
							},
						],
					},
				},
			});
		}
		if (own === "sales-state/v2") {
			if (write) {
				s.launches.push(body);
				if (s.refusal) {
					const [status, code] = s.refusal;
					s.refusal = undefined;
					return refuse(status, code);
				}
				s.state = body.state;
				s.launched = true;
			}
			const works: StepKey[] = [
				...(steps[1].ready ? (["product"] as const) : []),
				...(steps[2].ready ? (["sales_policy"] as const) : []),
				...(steps[3].ready ? (["bot"] as const) : []),
				...(s.tested ? (["question_test", "order_test"] as const) : []),
			];
			return answer(
				salesState({
					state: s.state,
					path: s.terms?.path ?? "direct",
					consultation: false,
					ready: works,
				}),
			);
		}
		if (own === "bot") {
			if (write && request.method() === "PATCH" && s.bot)
				s.bot = { ...s.bot, pending: [], sync_error: "" };
			if (request.method() === "DELETE") s.bot = null;
			return route.fulfill({
				json: { enabled: true, managed_enabled: s.managed, bot: s.bot },
			});
		}
		if (own === "bot/managed/username") {
			const username = url.searchParams.get("username");
			return answer({
				username,
				status: username === "band_bot" ? "taken" : "available",
			});
		}
		if (own === "bot/test")
			return route.fulfill({ json: { testers: [], orders: [] } });
		if (own === "dashboard")
			return route.fulfill({
				json: {
					items: [],
					has_orders: false,
					orders: true,
					finance: false,
					stock: false,
					actions: {},
				},
			});
		return route.fallback();
	});
}
export const next = (page: Page) =>
	page.getByRole("button", { name: "Davom etish" });
export const pick = (page: Page, name: string | RegExp) =>
	page.getByRole("radio", { name }).check();
export const heading = (page: Page) => page.getByRole("heading", { level: 1 });
export async function device(
	browser: { newContext: (o: object) => Promise<BrowserContext> },
	s: Server,
	width: number,
) {
	const context = await browser.newContext({
		viewport: { width, height: 740 },
	});
	const page = await context.newPage();
	await serve(page, s);
	return page;
}
