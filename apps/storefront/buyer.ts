// Buyer session and order requests. Only a Mini App opened by Telegram has them.
import { webApp } from "@tezroq/ui/telegram";
import { useEffect, useState } from "react";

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

export class BuyerError extends Error {
	constructor(
		/** Zero means that no answer came. */
		readonly status: number,
		readonly code = "",
		readonly fields: { variant_id?: string; available?: string }[] = [],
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
/** Opens the session once for all callers. Call it when the Mini App starts. */
export function enter() {
	opening ??= open().finally(() => {
		opening = undefined;
	});
	return opening;
}

export async function buyerRequest<T>(
	path: string,
	order?: { body: string | File; key?: string },
): Promise<T> {
	await enter();
	const headers: Record<string, string> = { "X-Telegram-User": account };
	const file = order?.body instanceof File ? order.body : undefined;
	if (order) headers["Content-Type"] = file?.type ?? "application/json";
	if (order?.key) headers["Idempotency-Key"] = order.key;
	const { status, body } = await send(
		path,
		{ method: order ? "POST" : "GET", headers, body: order?.body },
		// The server stops reading a file after 35 seconds.
		file && 45_000,
	);
	if (status >= 400)
		throw new BuyerError(status, body?.error?.code, body?.error?.fields);
	return body;
}

export type Shop = {
	open: boolean;
	require_name: boolean;
	require_phone: boolean;
	delivery: {
		zones: { zone: string; fee_minor: string }[];
		/** Fee when the store has no zones. */
		flat_minor?: string;
		/** Goods total with free delivery. Zero disables it. */
		free_from_minor?: string;
	} | null;
	name?: string;
	/** Empty until the seller saves the storefront settings. */
	color?: string;
	description?: string;
	layout?: string;
	comment?: boolean;
	logo_url?: string;
};
/** Public store settings. Undefined until they load, null when they do not. */
export function useShop(slug: string) {
	const [shop, setShop] = useState<Shop | null>();
	useEffect(() => {
		if (!slug) return;
		let live = true;
		// The server checks every rule again, so the form works without them.
		send("shop/" + slug, { credentials: "omit" })
			.then(({ status, body }) => {
				if (live) setShop(status === 200 ? body : null);
			})
			.catch(() => {
				if (live) setShop(null);
			});
		return () => {
			live = false;
		};
	}, [slug]);
	return shop;
}

// One key per basket and content. The same tap or a retry after a lost answer
// repeats the key, so the server returns the first order. The basket stays on
// the device when the Mini App closes, so its ID stays there too.
const attempts: Record<string, string> = {};
const basketKey = (slug: string) => `tezroq:attempt:${slug}:${account}`;
function basketID(slug: string) {
	try {
		attempts[slug] ||= localStorage.getItem(basketKey(slug)) ?? "";
	} catch {
		/* Keep it in memory. */
	}
	return attempts[slug] || newBasket(slug);
}
function newBasket(slug: string) {
	const id = crypto.randomUUID();
	attempts[slug] = id;
	try {
		localStorage.setItem(basketKey(slug), id);
	} catch {
		/* Keep it in memory. */
	}
	return id;
}
export async function placeOrder(slug: string, body: string) {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(basketID(slug) + slug + body),
	);
	const key = [...new Uint8Array(digest)]
		.map((b) => b.toString(16).padStart(2, "0"))
		.join("");
	const { order_id } = await buyerRequest<{ order_id: string }>(
		"shop/" + slug + "/checkout",
		{ body, key },
	);
	newBasket(slug);
	openOrder(order_id);
}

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
/** A payment method of the checkout preview. Send `method` and `version` back at checkout. */
export type PaymentChoice = {
	method: "cash" | "transfer" | "click";
	version: number;
	instruction: string;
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
};
/** `payment` of an own order. */
export type OrderPayment = {
	/** Null for an order without a known method. */
	method: PaymentChoice["method"] | null;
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
