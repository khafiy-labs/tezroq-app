import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import { salesState } from "./sales-mock";

// The fake API follows contracts/openapi/setup.yaml. database/setup_test.go
// runs the same rules against the real API.
const origin = "https://setup.test";
type Answers = Record<string, string | boolean>;
type Server = {
	name: string;
	open: boolean;
	version: number;
	answers: Answers;
	done: boolean;
	created: { body: unknown; key?: string }[];
	saved: Answers[];
	/** Statuses of the next writes. "lost" saves and loses the answer. */
	replies: (number | "lost")[];
};
const fresh = (): Server => ({
	name: "",
	open: false,
	version: 0,
	answers: {},
	done: false,
	created: [],
	saved: [],
	replies: [],
});

async function serve(target: Page | BrowserContext, state: Server) {
	await target.route(origin + "/**", (route) => {
		const request = route.request();
		const path = new URL(request.url()).pathname;
		if (!path.startsWith("/api/v1/"))
			return route.fulfill({
				path:
					"apps/admin/dist" +
					(path.startsWith("/assets/") ? path : "/index.html"),
			});
		const name = path.slice("/api/v1/".length);
		const view = () => ({
			version: state.version,
			answers: state.answers,
			completed_at: state.done ? "2026-12-24T10:00:00Z" : null,
		});
		const refuse = (status: number, code: string) =>
			route.fulfill({ status, json: { error: { code } } });
		// The session renews itself, so its request takes no reply.
		if (name.startsWith("auth/")) return route.fulfill({ status: 204 });
		const write = request.method() !== "GET";
		const reply = write ? state.replies.shift() : undefined;
		if (typeof reply === "number") return route.fulfill({ status: reply });
		const answer = (json: object, status = 200) =>
			reply === "lost" ? route.abort() : route.fulfill({ status, json });
		if (name === "stores")
			return route.fulfill({
				json: {
					stores: state.name
						? [
								{
									store_id: "a",
									organization_id: "org",
									name: state.name,
									active: true,
									role: "owner",
									setup: state.done ? "done" : "pending",
								},
							]
						: [],
				},
			});
		if (name === "organizations") {
			const body = request.postDataJSON();
			state.created.push({ body, key: request.headers()["idempotency-key"] });
			if (!state.name) {
				state.name = body.name;
				state.version = 1;
				state.answers = { industry: body.industry };
			}
			return answer({ organization_id: "org", store_id: "a" }, 201);
		}
		if (name === "store") {
			state.name = request.postDataJSON().name;
			return answer({ store_id: "a", name: state.name });
		}
		if (name === "stores/a/setup" && write) {
			const body = request.postDataJSON();
			if (JSON.stringify(body.answers) !== JSON.stringify(state.answers)) {
				if (body.expected_version !== state.version)
					return refuse(409, "STALE_SETUP");
				state.version++;
				state.answers = body.answers;
				state.saved.push(body.answers);
			}
			return answer(view());
		}
		if (name === "stores/a/setup") return route.fulfill({ json: view() });
		if (name === "stores/a/setup/finish") {
			state.done = true;
			return answer(view());
		}
		if (name === "stores/a/sales-state") {
			const quote = state.answers.purchase === "quote";
			return route.fulfill({
				json: salesState({
					state: state.open ? "live" : "draft",
					path: quote ? "quote" : "direct",
					ready: state.open ? undefined : quote ? ["sales_policy"] : [],
				}),
			});
		}
		if (name === "stores/a/dashboard")
			return route.fulfill({
				json: {
					items: [],
					orders: true,
					finance: false,
					stock: false,
					actions: {},
				},
			});
		return route.fulfill({ json: {} });
	});
}
const next = (page: Page) => page.getByRole("button", { name: "Davom etish" });
const pick = (page: Page, name: string | RegExp) =>
	page.getByRole("radio", { name }).check();
const step = (page: Page, n: number) =>
	expect(page.getByText(`${n} / 3-qadam`)).toBeVisible();

for (const width of [360, 390, 1440])
	test(`the owner answers three screens at ${width}`, async ({ page }) => {
		const errors: string[] = [];
		page.on("pageerror", (e) => errors.push(e.message));
		await page.setViewportSize({ width, height: 740 });
		const state = fresh();
		await serve(page, state);
		await page.goto(origin);
		await step(page, 1);
		// The phone and the logo are not a part of the questions.
		await expect(page.locator("input[type=tel], input[type=file]")).toHaveCount(
			0,
		);
		await page.getByLabel("Do‘kon nomi").fill(" Rayhon Cakes ");
		await pick(page, "Qandolat");
		await next(page).click();

		await step(page, 2);
		expect(state.created[0].body).toEqual({
			name: "Rayhon Cakes",
			industry: "confectionery",
		});
		await expect(page.getByRole("radio", { checked: true })).toHaveCount(0);
		await pick(page, /Buyurtma tushgach/);
		await pick(page, "Sanani so‘rash");
		await next(page).click();

		await step(page, 3);
		await pick(page, /Avval kelishish/);
		await expect(page.getByRole("status")).toContainText("Rayhon Cakes");
		await expect(page.getByRole("status")).toContainText("narx va muddatni");
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth),
		).toBe(width);
		await page.getByRole("button", { name: "Panelga o‘tish" }).click();

		const first = page.getByRole("region", { name: "Nimadan boshlaysiz" });
		await expect(first).toContainText("faqat sizga va sinovchilarga ko‘rinadi");
		await expect(first.getByRole("link")).toHaveText([
			"Mahsulot qo‘shish",
			"Hamma shartlar",
		]);
		await expect(first).toContainText(
			"Keyingi ishlar: Telegram bot → Sinov savoli",
		);
		expect(state.answers).toEqual({
			industry: "confectionery",
			preparation: "made",
			date: true,
			purchase: "quote",
		});
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth),
		).toBe(width);
		await page.reload();
		await expect(first).toBeVisible();
		expect(state.created).toHaveLength(1);
		state.open = true;
		const settings = page.waitForResponse("**/stores/a/sales-state");
		await page.reload();
		await settings;
		await expect(page.locator("#loader")).toBeHidden();
		await expect(first).toHaveCount(0);
		expect(errors).toEqual([]);
	});

test("a computer continues the draft of the phone", async ({ browser }) => {
	const state = fresh();
	const phone = await browser.newContext({
		viewport: { width: 390, height: 740 },
	});
	await serve(phone, state);
	const small = await phone.newPage();
	await small.goto(origin);
	await small.getByLabel("Do‘kon nomi").fill("Atlas");
	await pick(small, "Kiyim");
	await next(small).click();
	await pick(small, /Tayyor mahsulot/);
	await pick(small, "Variantlarni qo‘shish");
	await next(small).click();
	await step(small, 3);
	await phone.close();

	const desk = await browser.newContext({
		viewport: { width: 1440, height: 900 },
	});
	await serve(desk, state);
	const page = await desk.newPage();
	await page.goto(origin);
	await step(page, 3);
	await page.getByRole("button", { name: "Orqaga" }).click();
	await expect(page.getByRole("radio", { name: /Tayyor/ })).toBeChecked();
	await expect(
		page.getByRole("radio", { name: "Variantlarni qo‘shish" }),
	).toBeChecked();
	await page.getByRole("button", { name: "Orqaga" }).click();
	await expect(page.getByLabel("Do‘kon nomi")).toHaveValue("Atlas");
	expect(state.created).toHaveLength(1);
	await desk.close();
});

test("a new industry keeps the selected options and the name can change", async ({
	page,
}) => {
	const state = {
		...fresh(),
		name: "Atlas",
		version: 3,
		answers: { industry: "clothing", preparation: "both", variants: true },
	};
	await serve(page, state);
	await page.goto(origin);
	await page.getByRole("button", { name: "Orqaga" }).click();
	await page.getByRole("button", { name: "Orqaga" }).click();
	await page.getByLabel("Do‘kon nomi").fill("Gulzor");
	await pick(page, "Gullar");
	await next(page).click();
	await step(page, 2);
	await expect(page.getByRole("banner")).toContainText("Gulzor");
	// The new industry recommends the date and selects nothing.
	await expect(
		page.getByRole("radio", { name: "Sanani so‘rash" }),
	).toBeVisible();
	await expect(
		page.getByRole("radio", { name: "Sanani so‘rash" }),
	).not.toBeChecked();
	await expect(
		page.getByRole("radio", { name: "Variantlarni qo‘shish" }),
	).toBeChecked();
	expect(state.answers).toEqual({
		industry: "flowers",
		preparation: "both",
		variants: true,
	});
});

test("a confectioner with ready products gives no date", async ({ page }) => {
	const state = {
		...fresh(),
		name: "Shirin",
		version: 1,
		answers: { industry: "confectionery" } as Answers,
	};
	await serve(page, state);
	await page.goto(origin);
	await expect(
		page.getByRole("radio", { name: "Sanani so‘rash" }),
	).toBeVisible();
	await pick(page, /Tayyor mahsulot/);
	await expect(
		page.getByRole("radio", { name: "Sanani so‘rash" }),
	).toBeHidden();
	await next(page).click();
	await pick(page, /O‘zi rasmiylashtiradi/);
	await page.getByRole("button", { name: "Panelga o‘tish" }).click();
	await expect(
		page.getByRole("region", { name: "Nimadan boshlaysiz" }),
	).toBeVisible();
	expect(state.answers).toEqual({
		industry: "confectionery",
		preparation: "ready",
		purchase: "self",
	});
});

test("an error and a double tap keep the answers and one store", async ({
	page,
}) => {
	await page.setViewportSize({ width: 360, height: 400 });
	const state = fresh();
	state.replies = [502, "lost"];
	await serve(page, state);
	await page.goto(origin);
	await next(page).click();
	const title = page.getByLabel("Do‘kon nomi");
	await expect(title).toBeFocused();
	await expect(title).toBeInViewport();
	await expect(page.getByText("Do‘kon nomini kiriting")).toBeVisible();
	await title.fill("Atlas");
	await next(page).click();
	await expect(page.getByText("Bitta javobni tanlang")).toBeVisible();
	await expect(page.getByRole("radio", { name: "Kiyim" })).toBeFocused();
	await pick(page, "Kiyim");
	const twice = (b: HTMLButtonElement) => {
		b.click();
		b.click();
	};
	await next(page).evaluate(twice);
	await expect(page.getByRole("alert")).toContainText("ekranda qoldi");
	await expect(title).toHaveValue("Atlas");
	const again = page.getByRole("button", { name: "Qayta urinish" });
	await again.click();
	await expect.poll(() => state.created.length).toBe(1);
	await expect(page.getByRole("alert")).toBeVisible();
	await again.click();
	await step(page, 2);
	expect(state.created).toHaveLength(2);
	expect(state.created[1]).toEqual(state.created[0]);
	expect(state.created[0].key).toBeTruthy();

	await pick(page, /Ikkalasi/);
	await next(page).evaluate(twice);
	await step(page, 3);
	expect(state.saved).toHaveLength(1);
});

test("answers of another device are shown before a new try", async ({
	page,
}) => {
	const state = {
		...fresh(),
		name: "Atlas",
		version: 1,
		answers: { industry: "clothing" } as Answers,
	};
	await serve(page, state);
	await page.goto(origin);
	await pick(page, /Tayyor mahsulot/);
	state.version = 2;
	state.answers = { industry: "clothing", variants: false };
	await next(page).click();
	await expect(page.getByRole("alert")).toContainText("boshqa qurilmada");
	await expect(
		page.getByRole("radio", { name: "Hozircha kerak emas" }).first(),
	).toBeChecked();
	await expect(page.getByRole("radio", { name: /Tayyor/ })).toBeChecked();
	await page.getByRole("button", { name: "Qayta urinish" }).click();
	await step(page, 3);
	expect(state.answers).toEqual({
		industry: "clothing",
		variants: false,
		preparation: "ready",
	});
});

// A25/B13: realistic reduced viewport (the part of a mobile screen left by
// a keyboard), not a claim about a real OS keyboard. The same setup flow
// is exercised in both locales, with three active business configurations.
for (const ru of [false, true]) {
	for (const [width, kind, industry, preparation, purchase] of [
		[
			360,
			"clothing",
			["Kiyim", "Одежда"],
			["Tayyor mahsulot sotaman", "Продаю готовые товары"],
			["O‘zi rasmiylashtiradi", "Оформляет сам"],
		],
		[
			390,
			"confectionery",
			["Qandolat", "Кондитерские изделия"],
			["Buyurtma tushgach tayyorlayman", "Изготавливаю после заказа"],
			["Ikkala usul", "Оба способа"],
		],
		[
			1440,
			"furniture",
			["Mebel", "Мебель"],
			["Buyurtma tushgach tayyorlayman", "Изготавливаю после заказа"],
			["Avval kelishish", "Сначала договориться"],
		],
	] as const) {
		test(`P7 setup ${kind} ${width} ${ru ? "RU" : "UZ"}`, async ({
			page,
		}, info) => {
			const state = fresh();
			const i = ru ? 1 : 0;
			const height = width < 768 ? 390 : 900;
			await page.setViewportSize({ width, height });
			await page.addInitScript(
				(r) => localStorage.setItem("tezroq:lang", r ? "ru" : "uz-Latn"),
				ru,
			);
			await serve(page, state);
			await page.goto(origin);
			const next = page.getByRole("button", {
				name: ru ? "Продолжить" : "Davom etish",
			});
			const title = page.getByLabel(ru ? "Название магазина" : "Do‘kon nomi");
			const fits = async () =>
				expect(
					await page.evaluate(() => document.documentElement.scrollWidth),
				).toBe(width);
			await next.click();
			await expect(title).toBeFocused();
			await expect(title).toBeInViewport();
			await expect(
				page.getByText(
					ru ? "Введите название магазина" : "Do‘kon nomini kiriting",
				),
			).toBeVisible();
			await page.screenshot({ path: info.outputPath("validation.png") });
			await title.fill("P7 Test");
			await next.click();
			await expect(
				page.getByText(ru ? "Выберите один ответ" : "Bitta javobni tanlang"),
			).toBeVisible();
			await page.getByRole("radio", { name: industry[i] }).check();
			await fits();
			await next.click();
			await expect(
				page.getByText(ru ? "Шаг 2 из 3" : "2 / 3-qadam"),
			).toBeVisible();
			await page.getByRole("radio", { name: preparation[i] }).check();
			await expect(
				page.getByRole("radio", { name: preparation[i] }),
			).toBeChecked();
			await fits();
			await next.click();
			await expect(
				page.getByText(ru ? "Шаг 3 из 3" : "3 / 3-qadam"),
			).toBeVisible();
			await page.getByRole("radio", { name: new RegExp(purchase[i]) }).check();
			await expect(
				page.getByRole("radio", { name: new RegExp(purchase[i]) }),
			).toBeChecked();
			await fits();
			await page.screenshot({ path: info.outputPath("sale-path.png") });
			await page.getByRole("button", { name: ru ? "Назад" : "Orqaga" }).click();
			await expect(
				page.getByRole("radio", { name: preparation[i] }),
			).toBeChecked();
			await next.click();
			// The path can be chosen again without losing earlier questions.
			await page.getByRole("radio", { name: new RegExp(purchase[i]) }).check();
			const finish = page.getByRole("button", {
				name: ru ? "Перейти в панель" : "Panelga o‘tish",
			});
			await finish.evaluate((b: HTMLButtonElement) => {
				b.click();
				b.click();
			});
			await expect.poll(() => state.done).toBe(true);
			expect(state.created).toHaveLength(1);
			expect(state.answers.industry).toBe(kind);
			expect(state.answers.purchase).toBe(
				kind === "clothing"
					? "self"
					: kind === "confectionery"
						? "both"
						: "quote",
			);
		});
	}
}
