import { expect, type Page, test } from "@playwright/test";
import { pickup, sells } from "./options-mock";
import { mockTelegram, type Probe } from "./telegram-mock";

// The tests read the local time of the order history.
test.use({ timezoneId: "Asia/Tashkent" });

// The API here follows next_actions and handed_over_at of the contracts.
// database/order_stages_test.go runs the same steps against the real API.
// database/order_settlement_test.go does the same for the payment.
const orderID = "019fcf2b-6666-7000-8000-000000000001";
const total = 26500000;
type Receipt = { key: string; body: Record<string, unknown>; path: string };
const state = () => ({
	status: "confirmed",
	version: 2,
	paid: 0,
	receipts: [] as Receipt[],
	/** "lost" records the receipt and drops the answer. "open" cannot complete. */
	trouble: "" as "" | "lost" | "open",
	permissions: ["order.read", "order.update", "finance.record"],
	handed: null as string | null,
	next: ["ready", "processing", "cancelled"],
	quick: true,
	history: [
		{ status: "pending", at: "2026-12-24T06:00:00Z" },
		{ status: "confirmed", at: "2026-12-24T06:10:00Z" },
	],
	moves: [] as Record<string, unknown>[],
	reads: 0,
	/** Status of the next reads. Zero loses the answer. */
	fault: undefined as number | undefined,
});
type State = ReturnType<typeof state>;
const waits = (s: State) =>
	s.handed &&
	s.status === "ready" &&
	s.paid < total &&
	s.permissions.includes("finance.record")
		? "complete"
		: null;
const order = (s: State) => ({
	order_id: orderID,
	status: s.status,
	currency: "UZS",
	total_minor: "26500000",
	version: s.version,
	created_at: "2026-12-24T06:00:00Z",
	delivery: false,
	handed_over_at: s.handed,
	payment: {
		method: "cash",
		status: s.paid === total ? "paid" : s.paid ? "partial" : "unpaid",
		payable_minor: String(total),
		remaining_minor: String(total - s.paid),
		due_minor: String(s.status === "completed" ? 0 : total - s.paid),
	},
});
const page1 = (s: State) => ({
	...order(s),
	paid_minor: String(s.paid),
	delivery_minor: "0",
	advance_minor: "0",
	address: null,
	hold_time_zone: "Asia/Tashkent",
	quick_ready: s.quick,
	history: s.history,
	pickup: ["confirmed", "processing"].includes(s.status)
		? null
		: {
				ready_at: "2026-12-24T07:00:00Z",
				due_at: "2026-12-26T08:00:00Z",
				handed_at: s.handed,
			},
	lines: [
		{
			line_no: 1,
			variant_id: "v1",
			sku: "ATL",
			name: "Atlas ko‘ylak",
			options: ["XL"],
			quantity: "1",
			unit: "dona",
			total_minor: "26500000",
		},
	],
});
/** What the API does after a permitted step. */
function move(s: State, to: string) {
	s.version++;
	if (to === "handed_over") s.handed = "2026-12-24T08:30:00Z";
	else {
		s.status = to;
		s.history.push({
			status: to,
			at: to === "completed" ? "2026-12-24T08:50:00Z" : "2026-12-24T07:00:00Z",
		});
	}
	s.next =
		s.status === "ready"
			? s.handed
				? s.paid === total
					? ["completed"]
					: []
				: ["handed_over", "cancelled"]
			: s.status === "processing"
				? ["ready", "cancelled"]
				: [];
}

async function seller(page: Page, s: State, width: number, ru = false) {
	await page.addInitScript((ru) => {
		if (ru) localStorage.setItem("tezroq:lang", "ru");
		class Stream extends EventTarget {
			static OPEN = 1;
			static CLOSED = 2;
			readyState = 1;
			constructor() {
				super();
				streams.add(this);
				setTimeout(() => this.dispatchEvent(new Event("open")));
			}
			close() {
				this.readyState = 2;
				streams.delete(this);
			}
		}
		const streams = new Set<Stream>();
		Object.assign(window, {
			EventSource: Stream,
			__streams: () => streams.size,
			__emit: (kind: string) => {
				for (const stream of streams) stream.dispatchEvent(new Event(kind));
			},
		});
	}, ru);
	await page.clock.install({ time: "2026-12-24T09:00:00Z" });
	await page.route("**/*", (route) => {
		const request = route.request();
		const { hostname, pathname } = new URL(request.url());
		if (hostname !== "admin.test") return route.abort();
		if (!pathname.startsWith("/api/"))
			return route.fulfill({
				path: `apps/admin/dist${pathname.startsWith("/assets/") ? pathname : "/index.html"}`,
			});
		const path = pathname.replace("/api/v1/stores/shop", "");
		if (pathname === "/api/v1/stores")
			return route.fulfill({
				json: {
					stores: [
						{
							store_id: "shop",
							organization_id: "org",
							name: "Atlas",
							active: true,
							role: "owner",
							permissions: s.permissions,
						},
					],
				},
			});
		if (path.startsWith(`/orders/${orderID}/payments`)) {
			const body = request.postDataJSON();
			const key = request.headers()["idempotency-key"];
			const known = s.receipts.some((x) => x.key === key);
			s.receipts.push({ key, body, path });
			if (!known) s.paid += Number(body.amount_minor);
			if (s.trouble !== "open" && s.paid === total && s.status === "ready")
				move(s, "completed");
			else if (s.paid === total) s.next = ["completed"];
			if (s.trouble === "lost") {
				s.trouble = "";
				return route.abort();
			}
			return route.fulfill({
				json: {
					payment_id: key,
					remaining_minor: String(total - s.paid),
					completed: s.status === "completed",
				},
			});
		}
		if (path === `/orders/${orderID}/transitions`) {
			const body = request.postDataJSON();
			s.moves.push(body);
			move(s, body.status);
			return route.fulfill({ json: { order_id: orderID } });
		}
		if (path === "/orders" || path === `/orders/${orderID}`) {
			if (path !== "/orders") s.reads++;
			if (s.fault === 0) return route.abort();
			if (s.fault)
				return route.fulfill({
					status: s.fault,
					json: { error: { code: "ERROR" } },
				});
		}
		if (path === "/orders")
			return route.fulfill({
				json: {
					orders: [
						{
							...order(s),
							next_actions: s.next,
							payment_action: waits(s),
							customer_name: "Dilnoza Karimova",
							item_name: "Atlas ko‘ylak",
							item_count: 1,
						},
					],
					next_cursor: null,
					counts: { [s.status]: 1 },
				},
			});
		if (path === `/orders/${orderID}`)
			return route.fulfill({
				json: { ...page1(s), next_actions: s.next, payment_action: waits(s) },
			});
		return route.fulfill({
			json: { items: [], capabilities: {}, layers: {}, members: [] },
		});
	});
	await page.setViewportSize({ width, height: 900 });
	await page.goto("https://admin.test/orders");
	// The open order hides the list from the accessibility tree.
	const row = page.locator("tr").filter({ hasText: "#00000001" });
	await expect(row).toBeVisible();
	return { row, drawer: page.getByRole("dialog") };
}
const open = (page: Page) =>
	page.getByRole("button", { name: "#00000001", exact: true }).click();
const emit = (page: Page, kind: string) =>
	page.evaluate(
		(kind) =>
			(window as unknown as { __emit(kind: string): void }).__emit(kind),
		kind,
	);
const back = (page: Page) =>
	page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
const fits = async (page: Page, width: number) =>
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
		width,
	);

for (const [width, ru] of [
	[320, false],
	[360, false],
	[360, true],
	[1440, false],
] as const)
	test(`ready stock skips the preparation and waits for the money ${width} ${ru ? "ru" : "uz"}`, async ({
		page,
	}, info) => {
		const s = state();
		const { row, drawer } = await seller(page, s, width, ru);
		const ready = ru ? "Отметить готовым" : "Tayyor deb belgilash";
		await expect(row.getByRole("button", { name: ready })).toBeVisible();
		await open(page);
		await expect(
			drawer.getByRole("button", {
				name: ru ? "Начать подготовку" : "Tayyorlashni boshlash",
			}),
		).toBeEnabled();
		await drawer.getByRole("button", { name: ready }).click();
		const give = drawer.getByRole("button", {
			name: ru ? "Отметить выдачу" : "Topshirilganini belgilash",
			exact: true,
		});
		await expect(give).toBeEnabled();
		await give.click();
		const stage = ru
			? "Выдан · Ожидает оплаты"
			: "Topshirildi · To‘lov kutilmoqda";
		await expect(drawer.getByText(stage, { exact: true })).toBeVisible();
		expect(s.moves.map((body) => [body.expected_version, body.status])).toEqual(
			[
				[2, "ready"],
				[3, "handed_over"],
			],
		);
		// The payment is the only main action, and the button has the amount.
		await expect(give).toHaveCount(0);
		const accept = ru ? "Принять оплату" : "To‘lovni qabul qilish";
		const pay = drawer.getByRole("button", { name: accept });
		await expect(pay).toHaveCount(1);
		await expect(pay).toHaveText(
			ru ? /^Принять оплату · 265\s000\sсум$/ : /· 265\s000\sso‘m$/,
		);
		await expect(
			drawer.getByRole("button", {
				name: ru ? "Завершить заказ" : "Buyurtmani yakunlash",
			}),
		).toHaveCount(0);
		await expect(
			drawer.getByRole("button", {
				name: ru ? "Отменить заказ" : "Buyurtmani bekor qilish",
				exact: true,
			}),
		).toHaveCount(0);
		const events = drawer
			.locator("section")
			.filter({ hasText: ru ? "История статусов" : "Holatlar tarixi" })
			.last()
			.getByRole("listitem");
		await expect(events.first()).toHaveText(
			(ru ? "Выдан" : "Topshirildi") + "24.12.2026, 13:30",
		);
		await expect(events.nth(1)).toContainText(ru ? "Готов" : "Tayyor");
		await page.screenshot({ path: info.outputPath("detail.png") });
		await fits(page, width);
		await drawer
			.getByRole("button", { name: ru ? "Закрыть" : "Yopish" })
			.click();
		await expect(row).toContainText(stage);
		await fits(page, width);
		await page.screenshot({ path: info.outputPath("list.png") });

		// One confirmation of the seller records the money and completes the order.
		await row.getByRole("button", { name: accept }).click();
		await pay.click();
		expect(s.receipts).toHaveLength(0);
		await expect(drawer.getByLabel(ru ? "Сумма" : "Summa")).toHaveValue(
			/^265\s000$/,
		);
		await page.screenshot({ path: info.outputPath("form.png") });
		await fits(page, width);
		const save = drawer.getByRole("button", {
			name: ru
				? "Сохранить оплату и завершить заказ"
				: "To‘lovni saqlab, buyurtmani yakunlash",
		});
		await save.dblclick();
		await expect(
			drawer.getByText(ru ? "Завершён" : "Yakunlangan").first(),
		).toBeVisible();
		expect(new Set(s.receipts.map((x) => x.key)).size).toBe(1);
		expect(s.receipts[0].path).toMatch(/\/payments\/completion$/);
		expect(s.receipts[0].body).toEqual({
			amount_minor: String(total),
			currency: "UZS",
			method: "cash",
			reference: s.receipts[0].key,
			confirmed: true,
		});
		await expect(pay).toHaveCount(0);
		await expect(
			drawer.getByRole("button", {
				name: ru
					? "Записать полученные деньги вручную"
					: "Kelgan pulni qo‘lda yozish",
			}),
		).toBeVisible();
		await page.screenshot({ path: info.outputPath("done.png") });
	});

/** An order that the buyer has and did not pay. */
const received = () => {
	const s = state();
	move(s, "ready");
	move(s, "handed_over");
	return s;
};
const accept = "To‘lovni qabul qilish";
const finish = "To‘lovni saqlab, buyurtmani yakunlash";

for (const [width, scheme] of [
	[360, "light"],
	[1440, "dark"],
] as const)
	test(`a part of the money keeps the order open ${width} ${scheme}`, async ({
		page,
	}, info) => {
		const s = received();
		await page.addInitScript(
			(scheme) => localStorage.setItem("tezroq:theme", scheme),
			scheme,
		);
		const { row, drawer } = await seller(page, s, width);
		await open(page);
		await drawer.getByRole("button", { name: accept }).click();
		const amount = drawer.getByLabel("Summa");
		await amount.fill("265001");
		await drawer.getByRole("button", { name: "To‘lovni saqlash" }).click();
		await expect(drawer.getByRole("alert")).toContainText("oshmagan");
		expect(s.receipts).toHaveLength(0);
		await amount.fill("100000");
		await expect(drawer.getByRole("alert")).toHaveCount(0);
		await expect(drawer).toContainText(/Yana to‘lanadi: 165\s000/);
		await page.screenshot({ path: info.outputPath("part.png") });
		await drawer.getByRole("button", { name: "To‘lovni saqlash" }).click();
		const rest = drawer.getByRole("button", {
			name: /^Qolgan to‘lovni qabul qilish · 165\s000/,
		});
		await expect(rest).toBeVisible();
		await expect(drawer.getByText("Topshirildi · To‘lov")).toBeVisible();
		await drawer.getByRole("button", { name: "Yopish" }).click();
		await expect(
			row.getByRole("button", { name: /Qolgan to‘lovni .* · 165\s000/ }),
		).toBeVisible();
		await fits(page, width);
		await open(page);
		await rest.click();
		await drawer.getByRole("button", { name: finish }).click();
		await expect(drawer.getByText("Yakunlangan").first()).toBeVisible();
		expect(s.receipts.map((x) => x.body.amount_minor)).toEqual([
			"10000000",
			"16500000",
		]);
	});

test("a lost answer repeats one receipt", async ({ page }) => {
	const s = received();
	s.trouble = "lost";
	const { drawer } = await seller(page, s, 390);
	await open(page);
	await drawer.getByRole("button", { name: accept }).click();
	const save = drawer.getByRole("button", { name: finish });
	await save.click();
	await expect(drawer.getByRole("alert")).toContainText(
		"ikki marta yozilmaydi",
	);
	await save.click();
	await expect(drawer.getByText("Yakunlangan").first()).toBeVisible();
	expect(s.receipts).toHaveLength(2);
	expect(s.receipts[1]).toEqual(s.receipts[0]);
	expect(s.paid).toBe(total);
});

test("a failed completion keeps the receipt and offers only the completion", async ({
	page,
}) => {
	const s = received();
	s.trouble = "open";
	const { drawer } = await seller(page, s, 390);
	await open(page);
	await drawer.getByRole("button", { name: accept }).click();
	await drawer.getByRole("button", { name: finish }).click();
	await expect(
		drawer.getByText(/To‘lov saqlandi, lekin buyurtma yakunlanmadi/),
	).toBeVisible();
	await expect(drawer.getByRole("button", { name: accept })).toHaveCount(0);
	await drawer.getByRole("button", { name: "Buyurtmani yakunlash" }).click();
	await expect(drawer.getByText("Yakunlangan").first()).toBeVisible();
	expect(s.receipts).toHaveLength(1);
	expect(s.moves).toMatchObject([{ status: "completed" }]);
});

test("a receipt of another person closes the open form", async ({ page }) => {
	const s = received();
	const { drawer } = await seller(page, s, 390);
	await open(page);
	await drawer.getByRole("button", { name: accept }).click();
	await expect(drawer.getByLabel("Summa")).toBeVisible();
	s.paid = 10000000;
	await emit(page, "payment.recorded.v1");
	await expect(drawer.getByLabel("Summa")).toHaveCount(0);
	await expect(
		drawer.getByRole("button", { name: /^Qolgan to‘lovni .* · 165\s000/ }),
	).toBeVisible();
});

test("a member without finance.record sees who takes the money", async ({
	page,
}) => {
	const s = received();
	s.permissions = ["order.read", "order.update"];
	const { row, drawer } = await seller(page, s, 390);
	await expect(row.getByRole("button", { name: accept })).toHaveCount(0);
	await open(page);
	await expect(drawer).toContainText(
		"To‘lovni kassir yoki do‘kon egasi yozadi",
	);
	await expect(drawer.getByRole("button", { name: accept })).toHaveCount(0);
	await expect(
		drawer.getByRole("button", { name: "Kelgan pulni qo‘lda yozish" }),
	).toHaveCount(0);
	await expect(
		drawer.getByRole("button", { name: "Buyurtmani yakunlash" }),
	).toBeDisabled();
});

test("a made-to-order product keeps the preparation", async ({ page }) => {
	const s = state();
	s.quick = false;
	s.next = ["processing", "cancelled"];
	const { drawer } = await seller(page, s, 390);
	await open(page);
	await expect(
		drawer.getByRole("button", { name: "Tayyor deb belgilash" }),
	).toHaveCount(0);
	await drawer.getByRole("button", { name: "Tayyorlashni boshlash" }).click();
	await expect(
		drawer.getByRole("button", { name: "Tayyor deb belgilash" }),
	).toBeEnabled();
	expect(s.moves).toMatchObject([{ status: "processing" }]);
	// The API can refuse the step later, for example during the production.
	s.next = [];
	await emit(page, "order.updated.v1");
	await expect(
		drawer.getByRole("button", { name: "Tayyor deb belgilash" }),
	).toBeDisabled();
	await expect(
		drawer.getByRole("button", {
			name: "Buyurtmani bekor qilish",
			exact: true,
		}),
	).toHaveCount(0);
});

test("an open order follows the changes of another person", async ({
	page,
}) => {
	const s = state();
	const { row, drawer } = await seller(page, s, 1440);
	await open(page);
	await expect(
		drawer.getByRole("button", { name: "Tayyor deb belgilash" }),
	).toBeEnabled();
	// The list and the order share one stream, because the API permits two.
	expect(
		await page.evaluate(() =>
			(window as unknown as { __streams(): number }).__streams(),
		),
	).toBe(1);
	move(s, "ready");
	await emit(page, "order.updated.v1");
	await expect(
		drawer.getByRole("listitem").filter({ hasText: "Tayyor" }),
	).toContainText("12:00");
	await expect(row).toContainText("Tayyor");

	// A chat event does not concern the order.
	const reads = s.reads;
	await emit(page, "chat.message.v1");
	expect(s.reads).toBe(reads);

	// The person returns to the page. The stream was silent.
	move(s, "handed_over");
	await back(page);
	await expect(
		drawer.getByText("Topshirildi · To‘lov kutilmoqda", { exact: true }),
	).toBeVisible();

	// A failed refresh keeps the last answer and offers a retry.
	s.fault = 0;
	await back(page);
	await expect(drawer.getByRole("alert")).toContainText("Yangilab bo‘lmadi");
	await expect(drawer).toContainText("Atlas ko‘ylak");
	s.fault = undefined;
	await drawer.getByRole("button", { name: "Qayta urinish" }).click();
	await expect(drawer.getByRole("alert")).toHaveCount(0);

	// Without any event the page reads the order every 30 seconds.
	s.paid = total;
	s.next = ["completed"];
	await page.clock.runFor(31_000);
	await expect(
		drawer.getByRole("button", { name: "Buyurtmani yakunlash" }),
	).toBeEnabled();

	// A member who lost the access does not see the old answer.
	s.fault = 403;
	await emit(page, "order.updated.v1");
	await expect(drawer).toContainText(
		"Bu buyurtmani ko‘rishga ruxsatingiz yo‘q",
	);
	await expect(drawer).not.toContainText("Atlas ko‘ylak");
});

async function buyer(page: Page, s: State, width: number, ru = false) {
	await page.addInitScript(mockTelegram, { scheme: "light" });
	await page.addInitScript((ru) => {
		sessionStorage.setItem("tezroq:lang", ru ? "ru" : "uz-Latn");
		const { WebApp } = (
			window as unknown as { Telegram: { WebApp: { initData: string } } }
		).Telegram;
		WebApp.initData =
			"auth_date=1&hash=proof&user=" +
			encodeURIComponent(JSON.stringify({ id: 7 }));
	}, ru);
	await page.clock.install({ time: "2026-12-24T09:00:00Z" });
	await page.route("**/*", (route) => {
		const { hostname, pathname } = new URL(route.request().url());
		if (hostname !== "order.test") return route.abort();
		if (!pathname.startsWith("/api/"))
			return route.fulfill({
				path: `apps/storefront/dist${pathname.startsWith("/assets/") ? pathname : "/index.html"}`,
			});
		if (pathname.startsWith("/api/v1/auth/"))
			return route.fulfill({ status: 204 });
		if (pathname.endsWith("/shop/atlas"))
			return route.fulfill({
				json: { name: "Atlas", open: true, ...sells(pickup) },
			});
		if (pathname.endsWith("/me/orders"))
			return route.fulfill({
				json: {
					items: [{ ...order(s), lines: page1(s).lines }],
					next_cursor: null,
				},
			});
		if (pathname.includes("/me/orders/")) {
			s.reads++;
			return route.fulfill({ json: page1(s) });
		}
		return route.fulfill({ json: { items: [], enabled: false } });
	});
	await page.setViewportSize({ width, height: 900 });
	await page.goto("https://order.test/?tgWebAppStartParam=atlas");
	await page
		.getByRole("navigation")
		.getByRole("link", { name: ru ? "Заказы" : "Buyurtmalar" })
		.click();
}
const activate = (page: Page) =>
	page.evaluate(() =>
		(window as unknown as { __tg: Probe }).__tg.emit("activated"),
	);

for (const [width, ru] of [
	[320, true],
	[360, false],
	[1440, false],
] as const)
	test(`the buyer does not pick up a received order again ${width} ${ru ? "ru" : "uz"}`, async ({
		page,
	}, info) => {
		const s = state();
		move(s, "ready");
		await buyer(page, s, width, ru);
		const card = page.getByRole("button", { name: /Atlas ko‘ylak/ });
		await expect(card).toContainText(ru ? "Готов" : "Tayyor");

		// The buyer takes the order and opens the minimized Mini App again.
		move(s, "handed_over");
		await activate(page);
		const waits = ru
			? "Выдан · Ожидает оплаты"
			: "Topshirildi · To‘lov kutilmoqda";
		await expect(card).toContainText(waits);
		await page.screenshot({ path: info.outputPath("list.png") });
		await fits(page, width);
		await card.click();
		await expect(page.getByRole("heading", { name: waits })).toBeVisible();
		await expect(page.getByText(/olib ketishingiz|можно забрать/)).toHaveCount(
			0,
		);
		await expect(page.getByText(/Olib ketish muddati|Забрать до/)).toHaveCount(
			0,
		);
		const steps = page.getByRole("listitem");
		await expect(steps).toHaveCount(5);
		await expect(page.locator("li[aria-current=step]")).toHaveText(
			(ru ? "Выдан" : "Topshirildi") + "24.12.2026, 13:30",
		);
		await page.screenshot({
			path: info.outputPath("detail.png"),
			fullPage: true,
		});
		await fits(page, width);

		// The store takes the money while the page is open.
		s.paid = total;
		await back(page);
		await expect(page.getByRole("heading", { name: waits })).toHaveCount(0);
		move(s, "completed");
		await activate(page);
		await expect(
			page.getByRole("heading", { name: ru ? "Завершён" : "Yakunlandi" }),
		).toBeVisible();
	});

test("the buyer sees no preparation stage ahead for ready stock", async ({
	page,
}) => {
	const s = state();
	await buyer(page, s, 360);
	await page.getByRole("button", { name: /Atlas ko‘ylak/ }).click();
	await expect(page.getByRole("listitem")).toHaveCount(4);
	await expect(page.getByText("Tayyorlanmoqda")).toHaveCount(0);
	s.quick = false;
	await back(page);
	await expect(page.getByText("Tayyorlanmoqda")).toBeVisible();
});
