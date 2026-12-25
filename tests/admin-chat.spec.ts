import { expect, type Page, test } from "@playwright/test";

// The API here follows contracts/openapi/chat.yaml. database/chat_messages_test.go
// runs the queue, the photos and the store isolation against the real API.
const chatID = "aaaaaaaa-2222-4333-8444-000000000001";
const otherID = "aaaaaaaa-2222-4333-8444-000000000002";
const orderID = "99999999-2222-4333-8444-555555555555";
const png = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
	"base64",
);
const all = ["order.read", "customer.read", "chat.read", "chat.write"];

type Sent = { path: string; method: string; body: string; key: string };
type Row = ReturnType<typeof message>;
function message(seq: number, more: object = {}) {
	return {
		id: `m${seq}`,
		seq: String(seq),
		direction: "in",
		text: `Xabar ${seq}`,
		photo: null as object | null,
		order_id: null as string | null,
		order_number: null as number | null,
		reply_to: null,
		actor_id: null,
		status: "received",
		error: "",
		next_attempt_at: null,
		sent_at: null,
		created_at: new Date(Date.UTC(2026, 11, 24, 8, seq % 60)).toISOString(),
		automatic: false,
		...more,
	};
}

async function admin(page: Page, permissions = all) {
	const api = {
		messages: [
			message(1, {
				text: "Assalomu alaykum",
				order_id: orderID,
				order_number: 1001,
			}),
			message(2, {
				direction: "out",
				text: "Vaalaykum assalom!",
				status: "sent",
			}),
			message(3, {
				text: "Ko‘k rangi bormi?",
				order_id: orderID,
				order_number: 1001,
			}),
		] as Row[],
		unread: 1,
		status: "open",
		state: "linked",
		sent: [] as Sent[],
		/** Answers a request before the usual API does. */
		fault: undefined as
			| ((sent: Sent) => { http: number; code?: string } | undefined)
			| undefined,
		/** The stream refuses until this is true. */
		stream: false,
		active: "shop",
		offerMode: false,
		/** More fields of the sales state. */
		sales: {} as object,
		calendar: false,
		slots: [] as { id: string; starts_at: string; available: number }[],
		quote: undefined as any,
		/** The server refuses the phone of the next offer. */
		refusePhone: false,
	};
	const chat = (id: string, name: string) => {
		const last = api.messages.at(-1);
		return {
			id,
			customer: { id: null, name },
			order_id: id === chatID ? orderID : null,
			order_number: id === chatID ? 1001 : null,
			status: api.status,
			unread: id === chatID ? api.unread : 0,
			last_seq: last?.seq ?? "0",
			last_message: last && { ...last, photo: !!last.photo },
			last_message_at: last?.created_at ?? null,
			updated_at: "2026-12-24T08:00:00Z",
			state: api.state,
		};
	};
	await page.route("**/*", async (route) => {
		const request = route.request();
		const { hostname, pathname, searchParams } = new URL(request.url());
		if (hostname === "files.test")
			return route.fulfill({ contentType: "image/png", body: png });
		if (hostname !== "chat.test") return route.abort();
		if (!pathname.startsWith("/api/"))
			return route.fulfill({
				path: `apps/admin/dist${pathname.startsWith("/assets/") ? pathname : "/index.html"}`,
			});
		const path = pathname.slice(8);
		const method = request.method();
		const json = (body: object, status = 200) =>
			route.fulfill({ status, json: body });
		if (path.endsWith("/events"))
			return api.stream
				? route.fulfill({
						contentType: "text/event-stream",
						body: "retry: 200\n\n: ready\n\n",
					})
				: json({ error: { code: "STREAM_LIMIT" } }, 429);
		const sent = {
			path,
			method,
			body: path.endsWith("/photos") ? "" : (request.postData() ?? ""),
			key: request.headers()["idempotency-key"] ?? "",
		};
		const fault = api.fault?.(sent);
		if (method !== "GET" || path.endsWith("/chats"))
			api.sent.push({ ...sent, path: path + new URL(request.url()).search });
		if (fault?.http === 0) return route.abort();
		if (fault) return json({ error: { code: fault.code } }, fault.http);
		if (path === "stores")
			return json({
				stores: ["shop", "other"].map((id) => ({
					organization_id: "org",
					store_id: id,
					name: id === "shop" ? "Atlas" : "Bozor",
					active: id === api.active,
					permissions,
				})),
			});
		if (path === "session/store") {
			api.active = JSON.parse(sent.body).store_id;
			return json({});
		}
		if (path.endsWith("/sales-state"))
			return json({
				state: api.offerMode ? "live" : "paused",
				path: api.offerMode ? "quote" : "direct",
				accepts: { offers: api.offerMode },
				...api.sales,
			});
		if (path.includes("/quote-inquiries/")) {
			if (method === "GET")
				return json({
					offer: api.quote ?? null,
					methods: ["cash", "transfer"],
					slots: api.slots,
					calendar_configured: api.calendar,
					calendar_for_individual: api.calendar,
					tracks_stock: !api.calendar,
					made_to_order: api.calendar,
				});
			if (api.refusePhone) {
				api.refusePhone = false;
				return json({ error: { code: "INVALID_PHONE", field: "phone" } }, 422);
			}
			const d = JSON.parse(sent.body);
			api.quote = {
				id: "quote-1",
				inquiry_id: "m4",
				version: 1,
				status: "quoted",
				valid_until: new Date(Date.now() + 72 * 3600 * 1000).toISOString(),
				agreement: {
					...d,
					lines: d.lines.map((l: any) => ({ ...l, unit: "dona" })),
					method: d.payment_method,
					total_minor: "50000000",
					due_minor: "0",
					currency: "UZS",
				},
			};
			return json({
				offer: api.quote,
				share_url:
					"https://t.me/testbot?startapp=atlas_q_aaaaaaaa-2222-4333-8444-000000000017",
			});
		}
		const root = `stores/shop/chats`;
		if (path.startsWith("stores/other/chats"))
			return path === "stores/other/chats"
				? json({ items: [], next_cursor: null, unread_chats: 0 })
				: json({ error: { code: "CHAT_NOT_FOUND" } }, 404);
		if (path === root) {
			const q = (searchParams.get("q") ?? "").toLowerCase();
			const status = searchParams.get("status");
			const items = (
				api.messages.length
					? [chat(chatID, "Ali Valiyev"), chat(otherID, "Oybek")]
					: []
			)
				.filter((c) => c.customer.name.toLowerCase().includes(q))
				.filter((c) => !status || c.status === status);
			return json({
				items,
				next_cursor: null,
				unread_chats: api.unread ? 1 : 0,
			});
		}
		const one = `${root}/${chatID}`;
		if (path === one) {
			if (method === "PATCH") api.status = JSON.parse(sent.body).status;
			return json(chat(chatID, "Ali Valiyev"));
		}
		if (path === one + "/read") {
			api.unread = 0;
			return json({ unread: 0 });
		}
		if (path === one + "/photos")
			return json(
				{ id: "p9", status: "ready", error: "", width: 1, height: 1 },
				201,
			);
		if (path.startsWith(one + "/photos/"))
			return json({
				url: "https://files.test/full.png",
				preview_url: "https://files.test/preview.png",
			});
		if (path.endsWith("/retry")) {
			const id = path.split("/").at(-2);
			api.messages = api.messages.map((m) =>
				m.id === id ? { ...m, status: "pending", error: "" } : m,
			);
			return json(api.messages.find((m) => m.id === id) ?? {});
		}
		if (path === one + "/messages") {
			if (method === "POST") {
				const { text = "", photo_id, order_id } = JSON.parse(sent.body);
				const added = message(Number(api.messages.at(-1)?.seq ?? 0) + 1, {
					direction: "out",
					status: "pending",
					text,
					order_id: order_id ?? null,
					order_number: order_id ? 1001 : null,
					photo: photo_id
						? { id: photo_id, status: "ready", error: "", width: 4, height: 3 }
						: null,
				});
				api.messages = [...api.messages, added];
				return json(added, 201);
			}
			const limit = Number(searchParams.get("limit"));
			const after = searchParams.get("after");
			const cursor = searchParams.get("cursor");
			if (after) {
				const rest = api.messages.filter((m) => Number(m.seq) > Number(after));
				return json({
					items: rest.slice(0, limit),
					next_cursor: null,
					last_seq: "0",
					more_after: rest.length > limit,
				});
			}
			const known = api.messages.filter(
				(m) => !cursor || Number(m.seq) < Number(cursor),
			);
			const items = known.slice(-limit);
			return json({
				items,
				next_cursor: known.length > limit ? items[0].seq : null,
				last_seq: "0",
				more_after: false,
			});
		}
		if (path.endsWith(`/orders/${orderID}/chat`))
			return method === "POST"
				? json({ conversation_id: chatID, state: api.state })
				: json({ enabled: true, state: api.state });
		const order = {
			order_id: orderID,
			order_number: 1001,
			status: "pending",
			currency: "UZS",
			total_minor: "100000",
			paid_minor: "0",
			version: 1,
			lines: [],
			contact: "Ali",
		};
		if (path.endsWith(`/orders/${orderID}`)) return json(order);
		if (path.endsWith("/orders")) return json({ orders: [order] });
		return json({ items: [], capabilities: {}, layers: {}, members: [] });
	});
	return api;
}
const open = (page: Page, query = `?chat=${chatID}`) =>
	page.goto("https://chat.test/messages" + query);
const posted = (api: { sent: Sent[] }, end: string) =>
	api.sent.filter((s) => s.method === "POST" && s.path.endsWith(end));
/** The message with exactly this text. The time and the status do not count. */
const bubble = (page: Page, text: string) =>
	page
		.getByRole("article")
		.filter({ has: page.locator("p").getByText(text, { exact: true }) });
const shot = async (page: Page, name: string) => {
	if (process.env.CHAT_SHOTS)
		await page.screenshot({ path: `${process.env.CHAT_SHOTS}/${name}.png` });
};

for (const width of [360, 390, 1440])
	test(`the seller reads and answers at ${width}px`, async ({ page }) => {
		await page.setViewportSize({ width, height: width < 500 ? 740 : 900 });
		const api = await admin(page);
		await open(page, "");
		const row = page.getByRole("button", { name: /Ali Valiyev/ });
		await expect(row).toContainText("Ko‘k rangi bormi?");
		await expect(row).toContainText("№1001");
		await expect(row).toContainText("1 o‘qilmagan");
		await shot(page, `list-${width}`);
		await row.focus();
		await page.keyboard.press("Enter");
		await expect(bubble(page, "Ko‘k rangi bormi?")).toBeInViewport();
		// The screen shows the messages, so they are read. Nothing else is.
		await expect
			.poll(() => posted(api, "/read").map((s) => s.body))
			.toEqual(['{"seq":"3"}']);
		await expect(
			page.getByRole("heading", { name: "Ali Valiyev" }),
		).toBeVisible();
		const field = page.getByRole("textbox", { name: "Xabar matni" });
		await field.fill("Ha, bor");
		await page.keyboard.press("Shift+Enter");
		await page.keyboard.type("Ertaga");
		expect(posted(api, "/messages")).toHaveLength(0);
		await page.keyboard.press("Enter");
		await expect(bubble(page, "Ha, bor\nErtaga")).toContainText("Yuborilmoqda");
		await expect(field).toHaveValue("");
		await expect(field).toBeFocused();
		await expect(field).toBeInViewport();
		expect(JSON.parse(posted(api, "/messages")[0].body)).toEqual({
			text: "Ha, bor\nErtaga",
			order_id: orderID,
		});
		await shot(page, `chat-${width}`);
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth),
		).toBe(width);
		if (width > 500) {
			await expect(row).toBeVisible();
			return;
		}
		await expect(row).toBeHidden();
		await page.getByRole("button", { name: "Yozishmalar ro‘yxati" }).click();
		await expect(row).toBeFocused();
		await expect(field).toHaveCount(0);
		await row.click();
		await page.goBack();
		await expect(row).toBeVisible();
	});

test("a reconnect updates the same bubble and adds what was missed", async ({
	page,
}) => {
	const api = await admin(page);
	api.stream = true;
	api.messages.push(
		message(4, { direction: "out", text: "Kuting", status: "pending" }),
	);
	await open(page);
	await expect(bubble(page, "Kuting")).toContainText("Yuborilmoqda");
	// The status changes without a new sequence and without an event.
	const change = (status: string, error = "") => {
		api.messages = api.messages.map((m) =>
			m.id === "m4" ? { ...m, status, error } : m,
		);
	};
	change("uncertain", "DELIVERY_UNCERTAIN");
	await expect(bubble(page, "Kuting")).toContainText("noma’lum");
	change("failed", "BOT_REJECTED");
	await expect(bubble(page, "Kuting")).toContainText("Telegram xabarni qabul");
	change("sent");
	await expect(bubble(page, "Kuting")).toContainText("Telegram qabul qildi");
	await expect(bubble(page, "Kuting")).toHaveCount(1);
	// More messages than one page came while the stream was away.
	for (let seq = 5; seq <= 130; seq++) api.messages.push(message(seq));
	await expect(bubble(page, "Xabar 130")).toBeInViewport();
	await expect(page.getByRole("article")).toHaveCount(130);
	const texts = await page.getByRole("article").locator("p").allTextContents();
	expect(texts.slice(4)).toEqual(
		Array.from({ length: 126 }, (_, i) => `Xabar ${i + 5}`),
	);
	await expect(page.getByRole("log")).not.toContainText(/o‘qildi|yetkazildi/i);
});

test("a result above the newest page still arrives", async ({ page }) => {
	const api = await admin(page);
	api.stream = true;
	api.messages = [message(1, { direction: "out", status: "pending" })];
	await open(page);
	await expect(page.getByRole("article")).toContainText("Yuborilmoqda");
	for (let seq = 2; seq <= 90; seq++) api.messages.push(message(seq));
	await expect(page.getByRole("article")).toHaveCount(90);
	api.messages[0] = message(1, { direction: "out", status: "sent" });
	await expect(page.getByRole("article").first()).toContainText(
		"Telegram qabul qildi",
	);
});

test("the seller repeats a failed message, and an uncertain one only after a warning", async ({
	page,
}) => {
	await page.setViewportSize({ width: 360, height: 740 });
	const api = await admin(page);
	api.messages.push(
		message(4, {
			direction: "out",
			text: "Birinchi",
			status: "failed",
			error: "BOT_UNAVAILABLE",
		}),
		message(5, {
			direction: "out",
			text: "Ikkinchi",
			status: "uncertain",
			error: "DELIVERY_UNCERTAIN",
		}),
	);
	await open(page);
	await expect(bubble(page, "Birinchi")).toContainText("Yuborilmadi");
	await shot(page, "failed-360");
	await bubble(page, "Birinchi").getByRole("button").click();
	await expect(bubble(page, "Birinchi")).toContainText("Yuborilmoqda");
	expect(posted(api, "/m4/retry").map((s) => s.body)).toEqual(["{}"]);
	const again = bubble(page, "Ikkinchi").getByRole("button");
	await again.click();
	const dialog = page.getByRole("alertdialog");
	await expect(dialog).toContainText("ikki marta");
	await shot(page, "uncertain-360");
	await dialog.getByRole("button", { name: "Yopish" }).click();
	expect(posted(api, "/m5/retry")).toHaveLength(0);
	await again.click();
	await dialog.getByRole("button", { name: "Baribir yuborish" }).click();
	await expect(bubble(page, "Ikkinchi")).toContainText("Yuborilmoqda");
	expect(posted(api, "/m5/retry").map((s) => s.body)).toEqual([
		'{"confirm_duplicate":true}',
	]);
});

test("a lost answer keeps the text and repeats the same key", async ({
	page,
}) => {
	const api = await admin(page);
	await open(page);
	const field = page.getByRole("textbox", { name: "Xabar matni" });
	const send = page.getByRole("button", { name: "Yuborish", exact: true });
	await expect(send).toBeDisabled();
	api.fault = (s) =>
		s.path.endsWith("/messages") && s.method === "POST"
			? { http: 0 }
			: undefined;
	await field.fill("Yangi xat");
	await send.click();
	await expect(page.getByRole("alert")).toHaveText(
		"Javob kelmadi. Internetni tekshirib, qayta urining.",
	);
	await expect(field).toHaveValue("Yangi xat");
	api.fault = undefined;
	await send.click();
	await expect(bubble(page, "Yangi xat")).toHaveCount(1);
	await field.fill("Yangi xat");
	await send.click();
	await expect(bubble(page, "Yangi xat")).toHaveCount(2);
	const keys = posted(api, "/messages").map((s) => s.key);
	expect(keys[0]).toBeTruthy();
	expect(keys[1]).toBe(keys[0]);
	expect(keys[2]).not.toBe(keys[0]);
	await field.fill("a".repeat(4097));
	await expect(page.getByText("4097 / 4096")).toBeVisible();
	await expect(send).toBeDisabled();
});

for (const [ru, code, text] of [
	[
		false,
		"CHAT_DISABLED",
		"Xabar yuborilmadi. Yozishmalar hozir ishlamayapti. Tijoratchi bilan bog‘laning.",
	],
	[
		true,
		"CHAT_DISABLED",
		"Сообщение не отправлено. Переписка сейчас не работает. Свяжитесь с Tijoratchi.",
	],
	[
		false,
		"BOT_TOKEN_REVOKED",
		"Xabar yuborilmadi. Bot kaliti ishlamayapti. Bot sahifasida yangi kalitni qo‘ying.",
	],
	[
		true,
		"BOT_TOKEN_REVOKED",
		"Сообщение не отправлено. Ключ бота не работает. Вставьте новый на странице бота.",
	],
] as const)
	test(`a refused message says what to do: ${code} ${ru ? "ru" : "uz"}`, async ({
		page,
	}) => {
		if (ru)
			await page.addInitScript(() => localStorage.setItem("tezroq:lang", "ru"));
		const api = await admin(page);
		await open(page);
		api.fault = (s) =>
			s.path.endsWith("/messages") && s.method === "POST"
				? { http: 409, code }
				: undefined;
		const field = page.getByRole("textbox", {
			name: ru ? "Текст сообщения" : "Xabar matni",
		});
		await field.fill("Ha, bor");
		await page
			.getByRole("button", { name: ru ? "Отправить" : "Yuborish", exact: true })
			.click();
		await expect(page.getByRole("alert")).toHaveText(text);
		await expect(field).toHaveValue("Ha, bor");
	});

test("photos go both ways and open on the full screen", async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 800 });
	const api = await admin(page);
	const photo = { error: "", width: 4, height: 3 };
	api.messages.push(
		message(4, { text: "", photo: { ...photo, id: "p4", status: "ready" } }),
		message(5, { text: "", photo: { ...photo, id: "p5", status: "pending" } }),
		message(6, { text: "", photo: { ...photo, id: "p6", status: "failed" } }),
	);
	await open(page);
	await expect(page.getByText("Rasm yuklanmoqda…")).toHaveCount(1);
	await expect(page.getByText("Rasm ochilmadi")).toBeVisible();
	const zoom = page.getByRole("button", { name: "Rasmni kattalashtirish" });
	await zoom.click();
	const viewer = page.getByRole("dialog", { name: "Ali Valiyev" });
	await viewer.getByRole("button", { name: "Kattalashtirish" }).click();
	await page.keyboard.press("Escape");
	await expect(viewer).toHaveCount(0);

	const attach = page.locator("input[type=file]");
	const send = page.getByRole("button", { name: "Yuborish", exact: true });
	await attach.setInputFiles({
		name: "a.txt",
		mimeType: "text/plain",
		buffer: Buffer.from("x"),
	});
	await expect(page.getByRole("alert")).toContainText("Rasm to‘g‘ri kelmadi");
	api.fault = (s) =>
		s.path.endsWith("/photos")
			? { http: 503, code: "MEDIA_UNAVAILABLE" }
			: undefined;
	const file = { name: "a.png", mimeType: "image/png", buffer: png };
	await attach.setInputFiles(file);
	await expect(page.getByRole("alert")).toContainText(
		"Rasmni hozir yuborib bo‘lmaydi",
	);
	await expect(send).toBeDisabled();
	api.fault = undefined;
	await page.getByRole("button", { name: "Qayta urinish" }).last().click();
	await expect(page.getByText("Rasm tayyor")).toBeVisible();
	await shot(page, "photo-390");
	await page.getByRole("textbox", { name: "Xabar matni" }).fill("Mana");
	await send.click();
	await expect(bubble(page, "Mana").getByRole("img")).toBeVisible();
	// The newest message of the buyer has no order, so the answer has none.
	expect(JSON.parse(posted(api, "/messages")[0].body)).toEqual({
		text: "Mana",
		photo_id: "p9",
	});
	await expect(page.getByText("Rasm tayyor")).toHaveCount(0);
});

for (const [state, text] of [
	["not_started", "«Botni ochish»"],
	["blocked", "Mijoz botni bloklagan"],
])
	test(`the chat explains the state ${state}`, async ({ page }) => {
		await page.setViewportSize({ width: 360, height: 740 });
		const api = await admin(page);
		api.state = state;
		await open(page);
		await expect(page.getByRole("alert")).toContainText(text);
		await expect(
			page.getByRole("textbox", { name: "Xabar matni" }),
		).toHaveCount(0);
		await expect(bubble(page, "Ko‘k rangi bormi?")).toBeVisible();
		await shot(page, `${state}-360`);
	});

test("the order opens its chat, and the chat never changes the order", async ({
	page,
}) => {
	const api = await admin(page);
	await page.goto("https://chat.test/orders");
	await page.getByText("№1001").click();
	await page.getByRole("button", { name: "Mijozga yozish" }).click();
	await expect(page).toHaveURL(
		`https://chat.test/messages?chat=${chatID}&order=${orderID}&number=1001`,
	);
	await page.getByRole("textbox", { name: "Xabar matni" }).fill("Umumiy");
	await page.getByRole("button", { name: "Buyurtmasiz yozish" }).click();
	await page.getByRole("button", { name: "Yuborish", exact: true }).click();
	await expect(bubble(page, "Umumiy")).toBeVisible();
	expect(JSON.parse(posted(api, "/messages")[0].body)).toEqual({
		text: "Umumiy",
	});
	// The number opens the order beside the chat, without a second way to the chat.
	await page
		.getByRole("button", { name: "№1001", exact: true })
		.first()
		.click();
	const drawer = page.getByRole("dialog");
	await expect(drawer.getByText("Bot ulangan")).toBeVisible();
	await expect(
		drawer.getByRole("button", { name: "Mijozga yozish" }),
	).toHaveCount(0);
	expect(api.sent.filter((s) => s.path.includes("/transitions"))).toHaveLength(
		0,
	);
});

test("the inbox searches, filters and shows its empty and failed states", async ({
	page,
}) => {
	const api = await admin(page);
	api.fault = (s) => (s.path.endsWith("/chats") ? { http: 500 } : undefined);
	await open(page, "");
	await expect(page.getByRole("alert")).toContainText("yuklab bo‘lmadi");
	api.fault = undefined;
	await page.getByRole("button", { name: "Qayta urinish" }).click();
	await expect(page.getByRole("button", { name: /Oybek/ })).toBeVisible();
	const search = page.getByRole("searchbox");
	await search.fill("oyb");
	await expect(page.getByRole("button", { name: /Ali Valiyev/ })).toHaveCount(
		0,
	);
	await search.fill("yo‘q odam");
	await expect(page.getByText("Yozishma topilmadi")).toBeVisible();
	await search.fill("");
	await page.getByRole("button", { name: /Ali Valiyev/ }).click();
	await page.getByRole("button", { name: "Yopish", exact: true }).click();
	await expect(
		page.getByRole("button", { name: "Qayta ochish" }),
	).toBeVisible();
	await expect(page.getByText("Hali xabar yo‘q")).toBeVisible();
	await page.getByRole("button", { name: "Yopilgan" }).click();
	await expect(page.getByRole("button", { name: /Ali Valiyev/ })).toBeVisible();
	await page.getByRole("button", { name: /O‘qilmagan/ }).click();
	await expect
		.poll(() => api.sent.some((s) => s.path.includes("unread=true")))
		.toBe(true);
});

const manager = [
	...all,
	"store.read",
	"store.settings_update",
	"store.sales_manage",
];
for (const [name, sales, title, action, to] of [
	[
		"a paused store",
		{ state: "paused", questions: { status: "closed", issue: "" } },
		"Savollar yopiq",
		"Savdoni qayta ochish",
		"/sales",
	],
	[
		"terms without questions",
		{ state: "live", questions: { status: "closed", issue: "" } },
		"Savollar yopiq",
		"Savdo shartlarini o‘zgartirish",
		"/terms",
	],
	[
		"a store without a bot",
		{
			state: "live",
			questions: { status: "unavailable", issue: "BOT_NOT_CONNECTED" },
		},
		"Savollar kelmayapti",
		"Telegram botni ulash",
		"/bot",
	],
	[
		"a revoked token",
		{
			state: "live",
			questions: { status: "unavailable", issue: "BOT_TOKEN_REVOKED" },
		},
		"Savollar kelmayapti",
		"Kalitni almashtirish",
		"/bot",
	],
	[
		"a working store",
		{ state: "live", questions: { status: "open", issue: "" } },
		"Hali xabar yo‘q",
		"Botni ochish",
		"/bot",
	],
] as const)
	test(`the empty inbox names the next step for ${name}`, async ({
		page,
	}, info) => {
		await page.setViewportSize({ width: 360, height: 800 });
		const api = await admin(page, manager);
		api.messages = [];
		api.sales = sales;
		await page.goto("http://chat.test/messages");
		await expect(page.getByRole("heading", { name: title })).toBeVisible();
		await expect(page.getByRole("link", { name: action })).toHaveAttribute(
			"href",
			to,
		);
		await page.screenshot({ path: info.outputPath("empty.png") });
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth),
		).toBe(360);
	});

test("the inbox with messages says that new questions stopped", async ({
	page,
}) => {
	const api = await admin(page);
	api.sales = {
		state: "live",
		questions: { status: "unavailable", issue: "CHAT_DISABLED" },
	};
	await page.goto("http://chat.test/messages");
	await expect(
		page.getByText("Xabarlar xizmati hozir ishlamayapti."),
	).toBeVisible();
	await expect(page.getByRole("button", { name: /Ali Valiyev/ })).toBeVisible();
	// A seller cannot open the page of the bot.
	api.sales = {
		state: "live",
		questions: { status: "unavailable", issue: "BOT_TOKEN_REVOKED" },
	};
	await page.reload();
	await expect(page.getByText("Buni do‘kon egasi to‘g‘rilaydi.")).toBeVisible();
	await expect(
		page.getByRole("link", { name: "Kalitni almashtirish" }),
	).toHaveCount(0);
});

test("older messages load without a jump", async ({ page }) => {
	const api = await admin(page);
	api.messages = Array.from({ length: 120 }, (_, i) => message(i + 1));
	await open(page);
	await expect(bubble(page, "Xabar 120")).toBeInViewport();
	await expect(page.getByRole("article")).toHaveCount(50);
	const top = page.getByRole("article").first();
	await expect(top.locator("p")).toHaveText("Xabar 71");
	await page.getByRole("region", { name: "Xabarlar" }).evaluate((node) => {
		node.scrollTop = 60;
	});
	await expect(page.getByRole("article")).toHaveCount(100);
	await expect(bubble(page, "Xabar 71")).toBeInViewport();
	// A new message does not move the reader. A button leads to it.
	api.messages.push(message(121));
	api.unread = 1;
	const reads = posted(api, "/read").length;
	await page.evaluate(() => window.dispatchEvent(new Event("online")));
	const down = page.getByRole("button", { name: "Yangi xabarlar" });
	await expect(down).toBeVisible();
	await expect(bubble(page, "Xabar 71")).toBeInViewport();
	expect(posted(api, "/read")).toHaveLength(reads);
	await down.click();
	await expect(bubble(page, "Xabar 121")).toBeInViewport();
	await expect.poll(() => posted(api, "/read").length).toBe(reads + 1);
});

test("the text of a buyer stays text, and a notice has its own label", async ({
	page,
}) => {
	const api = await admin(page);
	api.messages.push(
		message(4, { text: "<img src=x onerror=alert(1)>" }),
		message(5, {
			direction: "out",
			status: "sent",
			automatic: true,
			text: "Atlas\nBuyurtma №1001 tasdiqlandi.",
		}),
	);
	await open(page);
	await expect(bubble(page, "<img src=x onerror=alert(1)>")).toBeVisible();
	await expect(page.getByRole("log").locator("img")).toHaveCount(0);
	await expect(
		bubble(page, "Atlas\nBuyurtma №1001 tasdiqlandi."),
	).toContainText("Avtomatik xabar");
});

test("another store never shows the open chat", async ({ page }) => {
	await admin(page);
	await open(page);
	await expect(bubble(page, "Assalomu alaykum")).toBeVisible();
	await page.getByRole("banner").getByLabel("Do‘kon").selectOption("other");
	await expect(page.getByText("Yozishma topilmadi")).toBeVisible();
	await expect(page.getByText("Ali Valiyev")).toHaveCount(0);
	await expect(page.getByText("Assalomu alaykum")).toHaveCount(0);
});

test("permissions decide who sees and who writes", async ({ page }) => {
	await admin(page, ["order.read", "customer.read"]);
	await page.goto("https://chat.test/orders");
	await expect(page.getByText("№1001")).toBeVisible();
	await expect(page.getByRole("link", { name: "Xabarlar" })).toHaveCount(0);
	await page.getByText("№1001").click();
	await expect(page.getByText("Bot ulangan")).toBeVisible();
	await expect(
		page.getByRole("button", { name: "Mijozga yozish" }),
	).toHaveCount(0);
	await page.unrouteAll();
	await admin(page, ["chat.read"]);
	await open(page);
	await expect(page.getByRole("link", { name: "Xabarlar" })).toBeVisible();
	await expect(page.getByText("ruxsatingiz yo‘q")).toBeVisible();
	await expect(page.getByRole("textbox", { name: "Xabar matni" })).toHaveCount(
		0,
	);
});

test("the page speaks Russian in the dark theme", async ({ page }) => {
	await page.addInitScript(() => {
		localStorage.setItem("tezroq:lang", "ru");
		localStorage.setItem("tezroq:theme", "dark");
	});
	await page.setViewportSize({ width: 1440, height: 900 });
	await admin(page);
	await open(page);
	await expect(page.getByRole("heading", { name: "Сообщения" })).toBeVisible();
	await expect(bubble(page, "Vaalaykum assalom!")).toContainText(
		"Принято Telegram",
	);
	await expect(
		page.getByRole("textbox", { name: "Текст сообщения" }),
	).toBeVisible();
	await shot(page, "chat-ru-dark-1440");
});

test("seller creates a buyer quote from the exact chat inquiry on mobile", async ({
	page,
}) => {
	await page.setViewportSize({ width: 390, height: 800 });
	const api = await admin(page, [...all, "order.create"]);
	api.offerMode = true;
	api.messages.push(
		message(4, {
			text: "Narxi qancha?",
			requested_date: "2027-01-05",
			inquiry_cart: [
				{ variant_id: "v1", quantity: "2", name: "Atlas", options: ["XL"] },
			],
		}),
	);
	await open(page);
	await page.getByRole("button", { name: "Narx taklifi", exact: true }).click();
	const section = page.getByRole("region", {
		name: "Narx taklifini tayyorlash",
	});
	await expect(section).toBeVisible();
	await expect(section).toContainText("Mijoz so‘ragan sana");
	await expect(section).toContainText("05.01.2027");
	await section.getByLabel("Bir dona narxi, so‘m").fill("250000");
	await section.getByLabel("Manzil", { exact: true }).fill("Navoiy 1");
	await expect(section.getByText(/500\s000/)).toBeVisible();
	await section.getByRole("button", { name: "Taklif yuborish" }).click();
	await expect(section.getByRole("status")).toContainText(
		"Narx taklifi saqlandi",
	);
	expect(api.quote.agreement.lines[0].quantity).toBe(2);
	expect(
		api.sent.filter(
			(s) => s.path.includes("quote-inquiries") && s.method === "POST",
		),
	).toHaveLength(1);
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
		390,
	);
});

test("an offer with delivery needs a real phone", async ({ page }, info) => {
	await page.setViewportSize({ width: 360, height: 800 });
	const api = await admin(page, [...all, "order.create"]);
	api.offerMode = true;
	api.messages.push(
		message(4, {
			text: "Narxi qancha?",
			inquiry_cart: [
				{ variant_id: "v1", quantity: "2", name: "Atlas", options: ["XL"] },
			],
		}),
	);
	await open(page);
	await page.getByRole("button", { name: "Narx taklifi", exact: true }).click();
	const section = page.getByRole("region", {
		name: "Narx taklifini tayyorlash",
	});
	await section.getByLabel("Bir dona narxi, so‘m").fill("250000");
	await section.getByLabel("Olish usuli").selectOption("delivery");
	await section.getByLabel("Manzil", { exact: true }).fill("Navoiy 1");
	const phone = section.getByLabel("Qabul qiluvchi telefoni");
	const submit = section.getByRole("button", { name: "Taklif yuborish" });
	await phone.fill("000000000");
	await phone.blur();
	await expect(phone).toHaveAttribute("aria-invalid", "true");
	await expect(
		section.getByText("Raqam faqat nollardan iborat bo‘lmaydi."),
	).toBeVisible();
	await expect(submit).toBeDisabled();
	await phone.fill("90 123");
	const wrong = section.getByText(/Raqamni to‘liq yozing/);
	await expect(wrong).toBeVisible();
	await page.screenshot({ path: info.outputPath("offer-phone.png") });
	await phone.fill("90 123-45-67");
	await expect(wrong).toHaveCount(0);
	// The answer of the server also appears under the field.
	api.refusePhone = true;
	await submit.click();
	await expect(wrong).toBeVisible();
	await phone.fill("90 123-45-68");
	await submit.click();
	await expect(section.getByRole("status")).toContainText(
		"Narx taklifi saqlandi",
	);
	expect(api.quote.agreement.phone).toBe("90 123-45-68");
});

test("seller selects an available calendar time, not a full slot", async ({
	page,
}) => {
	await page.setViewportSize({ width: 360, height: 800 });
	const api = await admin(page, [...all, "order.create"]);
	api.offerMode = true;
	api.calendar = true;
	api.slots = [
		{
			id: "slot-full",
			starts_at: new Date(Date.now() + 3 * 86400000).toISOString(),
			available: 0,
		},
		{
			id: "slot-free",
			starts_at: new Date(Date.now() + 4 * 86400000).toISOString(),
			available: 1,
		},
	];
	api.messages.push(message(4, { text: "Individual tort", inquiry_cart: [] }));
	await open(page);
	await page.getByRole("button", { name: "Narx taklifi", exact: true }).click();
	const section = page.getByRole("region", {
		name: "Narx taklifini tayyorlash",
	});
	await section.getByLabel("Bir dona narxi, so‘m").fill("250000.50");
	await section.getByLabel("Manzil", { exact: true }).fill("Navoiy 1");
	await expect(
		section.getByRole("button", { name: "Taklif yuborish" }),
	).toBeDisabled();
	const slots = section.getByLabel("Kalendar vaqti");
	await expect(slots.locator('option[value="slot-full"]')).toBeDisabled();
	await slots.selectOption("slot-free");
	await expect(
		section.getByLabel("Tayyor bo‘lish sanasi (Toshkent vaqti)"),
	).toBeDisabled();
	await section.getByRole("button", { name: "Taklif yuborish" }).click();
	await expect(section.getByRole("status")).toContainText(
		"Narx taklifi saqlandi",
	);
	const post = api.sent.find(
		(s) => s.method === "POST" && s.path.includes("quote-inquiries"),
	);
	expect(JSON.parse(post!.body)).toMatchObject({
		slot_id: "slot-free",
		slot_units: 1,
		ready_at: api.slots[1].starts_at,
		lines: [{ unit_minor: "25000050" }],
	});
});

test("individual advance preview has exact whole-som amounts and fixed choice on mobile", async ({
	page,
}) => {
	await page.setViewportSize({ width: 360, height: 800 });
	const api = await admin(page, [...all, "order.create"]);
	api.offerMode = true;
	api.messages.push(
		message(4, {
			text: "Narx taklifi",
			inquiry_cart: [
				{ variant_id: "v1", quantity: "1", name: "Atlas", options: [] },
			],
		}),
	);
	await open(page);
	await page.getByRole("button", { name: "Narx taklifi", exact: true }).click();
	const section = page.getByRole("region", {
		name: "Narx taklifini tayyorlash",
	});
	await section.getByLabel("Bir dona narxi, so‘m").fill("100005");
	await section.getByLabel("Manzil", { exact: true }).fill("Navoiy 1");
	await section.getByLabel("To‘lov usuli").selectOption("transfer");
	await section.getByLabel("Mijoz qachon to‘laydi?").selectOption("advance");
	await expect(section.getByText("Hozir to‘lanadi")).toBeVisible();
	await expect(section.getByText("Keyin to‘lanadi")).toBeVisible();
	await expect(section.getByText(/30\s002/)).toBeVisible();
	await expect(section.getByText(/70\s003/)).toBeVisible();
	await section
		.getByLabel("Oldindan to‘lov qanday hisoblanadi?")
		.selectOption("fixed");
	await section.getByLabel("Oldindan to‘lov, so‘m").fill("40000.50");
	await expect(
		section.getByRole("button", { name: "Taklif yuborish" }),
	).toBeDisabled();
	await section.getByLabel("Oldindan to‘lov, so‘m").fill("40000");
	await expect(section.getByText(/40\s000/)).toBeVisible();
	await expect(section.getByText(/60\s005/)).toBeVisible();
	await section.getByRole("button", { name: "Taklif yuborish" }).click();
	await expect(section.getByRole("status")).toContainText(
		"Narx taklifi saqlandi",
	);
	const post = api.sent.find(
		(s) => s.method === "POST" && s.path.includes("quote-inquiries"),
	);
	expect(JSON.parse(post!.body)).toMatchObject({
		advance_percent: 0,
		advance_basis: "total",
		advance_fixed_minor: "4000000",
	});
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
		360,
	);
});
