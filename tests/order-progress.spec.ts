import { expect, type Page, test } from "@playwright/test";
import { pickup, sells } from "./options-mock";
import { mockTelegram, type Probe } from "./telegram-mock";

// The API here follows next_actions and handed_over_at of the contracts.
// database/order_stages_test.go runs the same steps against the real API.
const orderID = "019fcf2b-6666-7000-8000-000000000001";
const paidStates = { unpaid: "26500000", paid: "0" } as const;
const state = () => ({
	status: "confirmed",
	version: 2,
	payment: "unpaid" as keyof typeof paidStates,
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
		status: s.payment,
		payable_minor: "26500000",
		remaining_minor: paidStates[s.payment],
	},
});
const page1 = (s: State) => ({
	...order(s),
	paid_minor: s.payment === "paid" ? "26500000" : "0",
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
		s.history.push({ status: to, at: "2026-12-24T07:00:00Z" });
	}
	s.next =
		s.status === "ready"
			? s.handed
				? s.payment === "paid"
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
							permissions: ["order.read", "order.update", "finance.record"],
						},
					],
				},
			});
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
			return route.fulfill({ json: { ...page1(s), next_actions: s.next } });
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
		const waits = ru
			? "Выдан · Ожидает оплаты"
			: "Topshirildi · To‘lov kutilmoqda";
		await expect(drawer.getByText(waits, { exact: true })).toBeVisible();
		expect(s.moves.map((body) => [body.expected_version, body.status])).toEqual(
			[
				[2, "ready"],
				[3, "handed_over"],
			],
		);
		// The API permits no step before the payment.
		await expect(give).toHaveCount(0);
		await expect(
			drawer.getByRole("button", {
				name: ru ? "Завершить заказ" : "Buyurtmani yakunlash",
			}),
		).toBeDisabled();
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
		await expect(row).toContainText(waits);
		await expect(
			row.getByRole("button", {
				name: ru ? "Принять оплату" : "To‘lovni qabul qilish",
			}),
		).toBeVisible();
		await fits(page, width);
		await page.screenshot({ path: info.outputPath("list.png") });

		// The payment opens the last step.
		s.payment = "paid";
		s.next = ["completed"];
		await emit(page, "payment.recorded.v1");
		await expect(row).not.toContainText(waits);
		await row
			.getByRole("button", {
				name: ru ? "Завершить заказ" : "Buyurtmani yakunlash",
			})
			.click();
		await drawer
			.getByRole("button", {
				name: ru ? "Завершить заказ" : "Buyurtmani yakunlash",
			})
			.click();
		await expect(
			drawer.getByText(ru ? "Завершён" : "Yakunlangan").first(),
		).toBeVisible();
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
	s.payment = "paid";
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
		s.payment = "paid";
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
