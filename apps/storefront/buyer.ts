// Buyer session and order requests. Only a Mini App opened by Telegram has them.
import { onReturn, webApp } from "@tezroq/ui/telegram";
import { useCallback, useEffect, useState } from "react";

const launch = new URLSearchParams(webApp()?.initData ?? "");
const proof = launch.get("hash");
function telegramID() {
	try {
		const id = JSON.parse(launch.get("user") ?? "null")?.id;
		return Number.isSafeInteger(id) && id > 0 && proof ? String(id) : "";
	} catch {
		return "";
	}
}
const account = telegramID();
/** True when Telegram says who the buyer is, so an order can be sent. */
export const canOrder = !!account;

const botKey = "tezroq:bot";
function launchedBot(): string | undefined {
	const asked = new URLSearchParams(location.search).get("bot");
	try {
		if (asked === null) {
			// Links inside the app drop the bot. A new launch has new signed data, so it forgets the bot.
			const last = JSON.parse(sessionStorage.getItem(botKey) ?? "null");
			return last?.proof === proof ? last?.bot : undefined;
		}
		sessionStorage.setItem(botKey, JSON.stringify({ proof, bot: asked }));
	} catch {
		/* storage may be unavailable */
	}
	return asked ?? undefined;
}
/** Bot of one store that opened the app. Undefined for the shared bot. */
export const bot = launchedBot();

/** Another variant of a product that is short, and that the buyer can order now. */
export type Remaining = {
	variant_id: string;
	options: string[];
	price_minor: string;
	available: string;
};

export class BuyerError extends Error {
	constructor(
		/** Zero means that no answer came. */
		readonly status: number,
		readonly code = "",
		readonly fields: {
			/** The refused field of the request, for example "recipient.phone". */
			path?: string;
			variant_id?: string;
			available?: string;
			/** An older server sends none. */
			remaining?: Remaining[];
			order_id?: string;
		}[] = [],
	) {
		super(code);
	}
}

export const asError = (e: unknown) =>
	e instanceof BuyerError ? e : new BuyerError(500);

/** A stalled connection fails after 20 seconds, so the buyer can retry. */
async function send(path: string, init: RequestInit, wait = 20_000) {
	const limit = new AbortController();
	const timer = setTimeout(() => limit.abort(), wait);
	try {
		const response = await fetch("/api/v1/" + path, {
			cache: "no-store",
			redirect: "error",
			...init,
			signal: limit.signal,
		});
		const text = await response.text();
		return { status: response.status, body: text ? JSON.parse(text) : null };
	} catch {
		throw new BuyerError(0);
	} finally {
		clearTimeout(timer);
	}
}
function post(action: string, body: object) {
	return send("auth/" + action, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});
}

// The session lasts one hour. Renew it earlier, when the buyer does something.
const renewAfter = 30 * 60_000;
const enteredKey = "tezroq:entered";
let entered: { proof: string | null; at: number } | undefined;
function lastEntry() {
	if (entered) return entered;
	try {
		return (
			JSON.parse(sessionStorage.getItem(enteredKey) ?? "null") ?? undefined
		);
	} catch {
		return undefined;
	}
}
async function open() {
	const last = lastEntry();
	const same = last?.proof === proof;
	if (same && Date.now() - last.at < renewAfter) return;
	// The signed data works once within five minutes. Later only the cookie can continue.
	let status = same
		? 401
		: (await post("telegram", { initData: webApp()?.initData, bot })).status;
	if (status === 401) status = (await post("refresh", {})).status;
	if (status !== 204) throw new BuyerError(status);
	entered = { proof, at: Date.now() };
	try {
		sessionStorage.setItem(enteredKey, JSON.stringify(entered));
	} catch {
		/* This page still knows the time. */
	}
}
let opening: Promise<void> | undefined;
let recovering: Promise<void> | undefined;
function rememberEntry(at: number) {
	entered = { proof, at };
	try {
		sessionStorage.setItem(enteredKey, JSON.stringify(entered));
	} catch {
		/* memory only */
	}
}
function recoverSession() {
	recovering ??= (async () => {
		rememberEntry(0);
		const status = (await post("refresh", {})).status;
		if (status !== 204) throw new BuyerError(status);
		rememberEntry(Date.now());
	})().finally(() => {
		recovering = undefined;
	});
	return recovering;
}
/** Opens the session once for all callers. Call it when the Mini App starts. */
export function enter() {
	if (recovering) return recovering;
	opening ??= open().finally(() => {
		opening = undefined;
	});
	return opening;
}

export async function buyerRequest<T>(
	path: string,
	order?: { body?: string | File; key?: string; method?: "DELETE" },
): Promise<T> {
	await enter();
	const headers: Record<string, string> = { "X-Telegram-User": account };
	const file = order?.body instanceof File ? order.body : undefined;
	if (order) headers["Content-Type"] = file?.type ?? "application/json";
	if (order?.key) headers["Idempotency-Key"] = order.key;
	const run = () =>
		send(
			path,
			{
				method: order ? (order.method ?? "POST") : "GET",
				headers,
				body: order?.body,
			},
			// The server stops reading a file after 35 seconds.
			file && 45_000,
		);
	const started = lastEntry()?.at;
	let answer = await run();
	if (answer.status === 401) {
		// A 401 was rejected before business logic. Refresh once, preserving
		// the exact body, account header and idempotency key.
		if (recovering || lastEntry()?.at === started || !lastEntry()?.at)
			await recoverSession();
		answer = await run();
		if (answer.status === 401) rememberEntry(0);
	}
	const { status, body } = answer;
	if (status >= 400)
		throw new BuyerError(status, body?.error?.code, body?.error?.fields);
	return body;
}

// Set after the first private answer, so the next requests go with the session.
let drafted = false;
/**
 * Reads a public route of the store. A draft store looks like an unknown one
 * without the session of its tester, so a 404 is asked again with the session.
 */
export async function readShop<T>(
	ask: (init: RequestInit) => Promise<T | null>,
): Promise<T | null> {
	const found = drafted ? null : await ask({ credentials: "omit" });
	if (found !== null || !canOrder) return found;
	try {
		await enter();
	} catch (e) {
		// A refused login leaves the first answer. Without a connection the buyer retries.
		const { status } = asError(e);
		if (status >= 400 && status < 500) return null;
		throw e;
	}
	const mine = await ask({
		credentials: "same-origin",
		headers: { "X-Telegram-User": account },
	});
	drafted = mine !== null;
	return mine;
}

/** A choice that the server offers. Send `option_id` back. */
type Option = {
	option_id: string;
	name: string;
	currency: string;
	required_fields: string[];
	/** Null when the option does not expire. */
	expires_at: string | null;
};
/** Where and when the buyer takes an order. */
export type PickupPoint = { address: string; hours: string };
export type FulfillmentOption = Option & {
	type: "pickup" | "delivery";
	/** Fee. Null when the zone decides it. */
	price_minor: string | null;
	/** Goods total with free delivery. Zero disables it. */
	free_from_minor: string;
	zones: { zone: string; fee_minor: string }[];
	/** Null for a delivery. The texts are empty until the store saves them. */
	pickup_point?: PickupPoint | null;
};
export type Shop = {
	industry?: string;
	ask_date?: boolean;
	test?: boolean;
	open: boolean;
	/** Only a live store is open. An older API does not send it. */
	state?: "draft" | "inquiries_only" | "live" | "paused";
	require_name: boolean;
	require_phone: boolean;
	/** A store that sells by a quote takes no direct order. */
	sales_path: "direct" | "quote";
	consultation: boolean;
	/** The store takes a new question now. Without it there is no form. */
	inquiries?: boolean;
	/** Only the ways that the store offers now. */
	fulfillment_options: FulfillmentOption[];
	name?: string;
	/** Empty until the seller saves the storefront settings. */
	color?: string;
	description?: string;
	layout?: string;
	comment?: boolean;
	logo_url?: string;
};
/**
 * Public store settings and a function that reads them again. Undefined until
 * they load, null when they do not.
 */
export function useShop(slug: string) {
	const [shop, setShop] = useState<Shop | null>();
	const [reads, setReads] = useState(0);
	const [testing, setTesting] = useState<boolean>();
	const reload = useCallback(() => setReads((n) => n + 1), []);
	useEffect(() => onReturn(reload), [reload]);
	// Tester status is private; the public catalog never tells other visitors.
	// biome-ignore lint/correctness/useExhaustiveDependencies: returning to the app reads the status again
	useEffect(() => {
		if (!slug || !canOrder) return;
		let live = true;
		void buyerRequest<{ test: boolean }>("shop/" + slug + "/me/test-mode")
			.then((answer) => {
				if (live && typeof answer?.test === "boolean") setTesting(answer.test);
			})
			.catch(() => {
				/* keep the last confirmed mode */
			});
		return () => {
			live = false;
		};
	}, [slug, reads]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: a new number reads the settings again
	useEffect(() => {
		if (!slug) return;
		let live = true;
		// The server checks every rule again, so the form works without them.
		readShop<Shop>(async (init) => {
			const { status, body } = await send("shop/" + slug, init);
			if (status !== 200 && status !== 404) throw new BuyerError(status);
			return status === 200 ? body : null;
		})
			.then((found) => {
				if (live) setShop(found);
			})
			.catch(() => {
				// A failed repeat keeps the settings that are known.
				if (live) setShop((old) => old ?? null);
			});
		return () => {
			live = false;
		};
	}, [slug, reads]);
	return [
		shop && testing !== undefined ? { ...shop, test: testing } : shop,
		reload,
	] as const;
}

// One durable identifier for a basket, including across a changed form,
// changed price, a dropped response or reopening Telegram. It contains no
// contact data. The server rejects changed payloads for the same key and
// returns only the authenticated buyer's previous order ID.
const attempts: Record<string, string> = {};
const basketKey = (slug: string) => `tezroq:checkout-v2:${slug}:${account}`;
function basketID(slug: string) {
	try {
		const previous =
			attempts[slug] ||
			localStorage.getItem(basketKey(slug)) ||
			crypto.randomUUID();
		localStorage.setItem(basketKey(slug), previous);
		attempts[slug] = previous;
		return previous;
	} catch {
		// Without durable storage the same attempt cannot be recovered safely.
		throw new BuyerError(422, "CHECKOUT_STORAGE");
	}
}
/** Only rotate after the order is known and the empty basket has been persisted. */
export function finishCheckout(slug: string, cleared: boolean) {
	if (!cleared) return;
	try {
		if (localStorage.getItem(basketKey(slug)) !== attempts[slug]) return;
		const next = crypto.randomUUID();
		localStorage.setItem(basketKey(slug), next);
		attempts[slug] = next;
	} catch {
		/* keep old key rather than risk creating a second order */
	}
}
export async function placeOrder(slug: string, body: string) {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(slug + ":" + basketID(slug)),
	);
	const key = Array.from(new Uint8Array(digest), (b) =>
		b.toString(16).padStart(2, "0"),
	).join("");
	try {
		const { order_id } = await buyerRequest<{ order_id: string }>(
			"shop/" + slug + "/checkout",
			{ body, key },
		);
		openOrder(order_id);
	} catch (e) {
		// A changed body after an ambiguous first response must not silently
		// become another order. The server has already scoped the existing ID.
		if (e instanceof BuyerError && e.code === "IDEMPOTENCY_KEY_REUSED") {
			const id = e.fields.find((field) => field.order_id)?.order_id;
			if (id && /^[a-zA-Z0-9-]+$/.test(id)) {
				openOrder(id);
				throw new BuyerError(409, "PREVIOUS_ORDER_FOUND");
			}
		}
		throw e;
	}
}

/** Runs the checkout of a tester. The server creates no order. */
export const testOrder = (slug: string, body: string, key: string) =>
	buyerRequest<{ total_minor: string }>("shop/" + slug + "/checkout/test", {
		body,
		key,
	});

/** Where a transfer goes. */
export type PaymentDetails = {
	kind: "card" | "bank";
	holder: string;
	/** Full number. Only an own order that waits for a transfer has it. */
	account?: string;
	account_mask?: string;
	bank?: string;
	bank_code?: string;
};
export type PaymentOption = Option & {
	type: "cash" | "transfer" | "click";
	/** Extra fee of this way to pay. */
	price_minor: string;
	instruction: string;
	/** Payment that the seller needs before the order goes on. */
	due_minor: string;
	details: PaymentDetails | null;
};
export type PaymentAttempt = {
	attempt_id: string;
	status: "open" | "pending_review" | "accepted" | "rejected";
	amount_minor: string;
	currency: string;
	/** Why the store refused the receipt. */
	reason?: string;
	submitted_at?: string | null;
	review_due_at?: string | null;
	review_overdue_at?: string | null;
};
/** `payment` of an own order. */
export type OrderPayment = {
	/** Null for an order without a known method. */
	method: PaymentOption["type"] | null;
	status:
		| "unpaid"
		| "pending_review"
		| "partial"
		| "paid"
		| "rejected"
		| "refunded";
	due_minor: string;
	paid_minor: string;
	refunded_minor: string;
	payable_minor?: string;
	return_approved_minor?: string;
	refund_due_minor?: string;
	remaining_minor?: string;
	received_minor?: string;
	stock_review?: boolean;
	provider_pending?: boolean;
	provider_refund_pending?: boolean;
	payment_deadline?: string | null;
	payment_expired?: boolean;
	retry_blocked?: boolean;
	retry_until?: string | null;
	retry_verified?: boolean;
	instruction: string;
	details: PaymentDetails | null;
	attempt: PaymentAttempt | null;
};
/** Starts the payment of an own order. The server sets the amount. A repeat returns the same attempt. */
export const startPayment = (slug: string, order: string, key: string) =>
	buyerRequest<PaymentAttempt>(
		`shop/${slug}/me/orders/${encodeURIComponent(order)}/payment-attempts`,
		{ body: "{}", key },
	);
const receiptPath = (slug: string, order: string, attempt: string) =>
	`shop/${slug}/me/orders/${encodeURIComponent(order)}/payment-attempts/${encodeURIComponent(attempt)}/receipt`;
/** Sends the proof of a transfer. The same file again returns the same attempt. */
export const sendReceipt = (
	slug: string,
	order: string,
	attempt: string,
	file: File,
) =>
	buyerRequest<PaymentAttempt>(receiptPath(slug, order, attempt), {
		body: file,
	});
/** Temporary private addresses of the receipt that the buyer sent. */
export const receiptLinks = (slug: string, order: string, attempt: string) =>
	buyerRequest<{ url: string; preview_url: string }>(
		receiptPath(slug, order, attempt),
	);

const orderKey = "tezroq:order";
let shown = "";
export function openOrder(id: string) {
	shown = id;
	try {
		sessionStorage.setItem(orderKey, id);
	} catch {
		/* The page shows it until a reload. */
	}
}
export function openedOrder() {
	try {
		return shown || (sessionStorage.getItem(orderKey) ?? "");
	} catch {
		return shown;
	}
}
