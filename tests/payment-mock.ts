import type { Page } from "@playwright/test";
import {
	cash,
	offered as options,
	pickup,
	sells,
	transfer,
} from "./options-mock";
import { mockTelegram } from "./telegram-mock";

export const origin = "https://pay.test";
export const product = "11111111-2222-3333-4444-555555555555";
export const order = "99999999-2222-3333-4444-555555555555";
const attempt = "77777777-2222-3333-4444-555555555555";
/** A synthetic card number. */
export const card = "0000111122223333";

export const methods = { cash, transfer };

/** The buyer API of contracts/openapi/buyer.yaml with one order and its payment. */
export async function payShop(
	page: Page,
	{ offered = [cash, transfer] as object[] } = {},
) {
	await page.addInitScript(mockTelegram, {
		platform: "android",
		scheme: "light",
	});
	await page.addInitScript(() => {
		const { WebApp } = (
			window as unknown as { Telegram: { WebApp: Record<string, unknown> } }
		).Telegram;
		WebApp.initData = new URLSearchParams({
			auth_date: "1",
			user: JSON.stringify({ id: 7 }),
			hash: "proof",
		}).toString();
	});
	const state = {
		offered,
		/** Ways to receive the order. The preview reads the same point. */
		ways: [pickup] as object[],
		/** Answers that refuse the next checkouts. */
		refusals: [] as string[],
		price: "26500000" as string | null,
		point: undefined as { address: string; hours: string } | undefined,
		/** The point in the order. Undefined for an order without a copy. */
		kept: undefined as { address: string; hours: string } | undefined,
		checkouts: [] as { key: string; body: Record<string, unknown> }[],
		starts: [] as string[],
		receipts: [] as { type: string; bytes: number }[],
		/** Fault of the next receipt. "lost" saves it and drops the answer. */
		faults: [] as ("lost" | "offline" | { status: number; code: string })[],
		lostCheckout: false,
		delay: 0,
		method: "transfer",
		order: "pending",
		status: "unpaid",
		total: "26500000",
		due: "13250000",
		paid: "0",
		paymentDeadline: undefined as string | undefined,
		paymentExpired: false,
		retryBlocked: false,
		retryUntil: undefined as string | undefined,
		attempt: null as null | Record<string, unknown>,
		receipt: undefined as Buffer | undefined,
	};
	const payment = () => ({
		method: state.method,
		status: state.status,
		due_minor: state.due,
		paid_minor: state.paid,
		refunded_minor: "0",
		payment_deadline: state.paymentDeadline,
		payment_expired: state.paymentExpired,
		retry_blocked: state.retryBlocked,
		retry_until: state.retryUntil,
	});
	await page.route("**/*", async (route) => {
		const request = route.request();
		const url = new URL(request.url());
		if (url.href === "https://media.test/receipt?signature=x")
			return route.fulfill({ contentType: "image/png", body: state.receipt });
		if (url.origin !== origin) return route.abort();
		const path = url.pathname;
		if (!path.startsWith("/api/"))
			return route.fulfill({
				path: `apps/storefront/dist${path.startsWith("/assets/") ? path : "/index.html"}`,
			});
		const refuse = (status: number, code: string) =>
			route.fulfill({ status, json: { error: { code, fields: [] } } });
		if (path.startsWith("/api/v1/auth/")) return route.fulfill({ status: 204 });
		if (path.endsWith(`/products/${product}`))
			return route.fulfill({
				json: {
					id: product,
					name: "Atlas ko‘ylak",
					variants: [
						{ id: "v1", combination: ["size", "XL"], price_minor: state.price },
					],
				},
			});
		if (path.endsWith("/products") || path.endsWith("/categories"))
			return route.fulfill({ json: { items: [] } });
		if (path.endsWith("/shop/atlas"))
			return route.fulfill({
				json: {
					name: "Atlas",
					open: true,
					require_name: true,
					require_phone: true,
					comment: false,
					...sells(...state.ways),
				},
			});
		if (path.endsWith("/checkout/preview"))
			return route.fulfill({
				json: {
					pricing_revision: "rev",
					merchandise_minor: state.total,
					delivery_minor: "0",
					total_minor: state.total,
					...options(request.postDataJSON(), state.offered),
					...(state.point && {
						fulfillment_options: [{ ...pickup, pickup_point: state.point }],
					}),
				},
			});
		if (path.endsWith("/checkout")) {
			const body = request.postDataJSON();
			state.checkouts.push({
				key: request.headers()["idempotency-key"] ?? "",
				body,
			});
			const refusal = state.refusals.shift();
			if (refusal) return refuse(409, refusal);
			state.method =
				body.payment_option_id === transfer.option_id ? "transfer" : "cash";
			if (state.method === "cash") state.due = state.total;
			if (state.lostCheckout) {
				state.lostCheckout = false;
				return route.abort();
			}
			return route.fulfill({ status: 201, json: { order_id: order } });
		}
		if (path.endsWith("/payment-attempts")) {
			state.starts.push(request.headers()["idempotency-key"] ?? "");
			if (!state.attempt || state.attempt.status === "rejected")
				state.attempt = {
					attempt_id: attempt,
					status: "open",
					currency: "UZS",
					reason: "",
					submitted_at: null,
				};
			if (state.attempt.status === "open")
				state.attempt.amount_minor = state.due;
			return route.fulfill({ status: 201, json: state.attempt });
		}
		if (path.endsWith("/receipt") && request.method() === "GET")
			return route.fulfill({
				json: {
					url: "https://media.test/receipt?signature=x",
					preview_url: "https://media.test/receipt?signature=x",
				},
			});
		if (path.endsWith("/receipt")) {
			const body = request.postDataBuffer();
			state.receipts.push({
				type: request.headers()["content-type"] ?? "",
				bytes: body?.length ?? 0,
			});
			if (state.delay) await new Promise((r) => setTimeout(r, state.delay));
			const fault = state.faults.shift();
			if (fault === "offline") return route.abort();
			if (typeof fault === "object") return refuse(fault.status, fault.code);
			state.receipt = body ?? undefined;
			state.status = "pending_review";
			state.attempt = {
				...state.attempt,
				status: "pending_review",
				submitted_at: "2026-12-23T10:05:00Z",
			};
			if (fault === "lost") return route.abort();
			return route.fulfill({ status: 201, json: state.attempt });
		}
		const row = {
			order_id: order,
			order_number: 1001,
			status: state.order,
			currency: "UZS",
			total_minor: state.total,
			lines: [
				{
					variant_id: "v1",
					name: "Atlas ko‘ylak",
					options: ["XL"],
					quantity: "1",
					total_minor: state.total,
				},
			],
		};
		if (path.endsWith("/me/orders"))
			return route.fulfill({
				json: {
					items: [
						{ ...row, created_at: "2026-12-23T10:00:00Z", payment: payment() },
					],
					next_cursor: null,
				},
			});
		const paying = state.method === "transfer";
		return route.fulfill({
			json: {
				...row,
				delivery: false,
				delivery_minor: "0",
				advance_minor: paying ? state.due : "0",
				address: null,
				pickup_point: state.kept ?? null,
				comment: null,
				history: [{ status: state.order, at: "2026-12-23T10:00:00Z" }],
				payment: {
					...payment(),
					instruction: paying ? transfer.instruction : "",
					details: !paying
						? null
						: state.due === "0"
							? transfer.details
							: {
									kind: "card",
									holder: "ALI VALIYEV",
									account: card,
									bank: "Sinov bank",
								},
					attempt: state.attempt,
				},
			},
		});
	});
	return state;
}

/** Goes from the product link to the last checkout step. */
export async function toConfirm(page: Page) {
	await page.goto(`${origin}/?tgWebAppStartParam=atlas_${product}`);
	await page.getByText("XL").click();
	await page.getByText("Savatchaga qo‘shish").click();
	await page.getByText("Savatchani ochish").click();
	await page.getByRole("button", { name: "Rasmiylashtirish" }).click();
	await page.getByLabel("Ismingiz").fill("Ali");
	await page.getByLabel("Telefon").fill("+998 90 123 45 67");
	await page.getByText(/Davom etish/).click();
}
