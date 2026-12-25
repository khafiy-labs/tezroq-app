import { expect, type Page, test } from "@playwright/test";
import { button, origin, serve, shirt } from "./product-api";

const saved = {
	bot_id: "7123456789",
	username: "atlas_bot",
	app_url: "https://app.example.org/?bot=7123456789",
	has_main_app: false,
	version: 3,
	name_uz: "Atlas",
	name_ru: "",
	short_uz: "Bolalar kiyimi",
	short_ru: "",
	description_uz: "",
	description_ru: "",
	welcome_uz: "",
	welcome_ru: "",
	menu_text: "Do‘kon",
	photo_media: "",
	photo_url: "",
	synced_at: "2026-12-23T10:00:00Z" as string | null,
	sync_error: "",
	retry_at: null as string | null,
	pending: [] as string[],
	default_fields: ["name_uz", "menu_text"],
	defaults: {
		name_uz: "Atlas",
		name_ru: "",
		short_uz: "Atlas — onlayn do‘kon.",
		short_ru: "Atlas — онлайн-магазин.",
		description_uz: "Atlas — onlayn do‘kon. Buyurtma bering.",
		description_ru: "Atlas — онлайн-магазин. Оформляйте заказы.",
		welcome_uz: "Assalomu alaykum! Atlas do‘koniga xush kelibsiz.",
		welcome_ru: "Здравствуйте! Добро пожаловать в магазин «Atlas».",
		menu_text: "Do‘konni ochish",
		photo: "logo",
		photo_media: "logo-1",
		photo_url: "https://cdn.test/logo.png",
	},
};
type Bot = typeof saved & { foreign_webhook?: boolean };
type Answer = { bot: Bot | null };
type ManagedMock = {
	id: string;
	state: string;
	suggested_username: string;
	expires_at: string;
	candidate_id?: string;
	candidate_username?: string;
	link?: string;
	command?: string;
};
type Refusal = { status: number; error: object };
const admin = ["store.read", "store.settings_update", "media.write"];
const owner = [...admin, "store.bot_manage"];
const oldLink = "https://t.me/demo_bot/shop?startapp=atlas";

async function open(
	page: Page,
	{
		path = "/bot",
		bot = saved,
		permissions = admin,
		enabled,
		managedEnabled,
		status,
		settle = () => ({}),
		live,
	}: {
		path?: string;
		bot?: Bot | null;
		permissions?: string[];
		/** The API can connect a bot. */
		enabled?: boolean;
		managedEnabled?: boolean;
		/** Refuses to read the bot. */
		status?: number;
		/** What Telegram did with a write: a change of the bot, or a refusal. */
		settle?: (body: Record<string, unknown>) => Partial<Bot> | Refusal;
		/** What Telegram has now, or a refusal. */
		live?: { current: object; differs: string[] } | Refusal;
	} = {},
) {
	const state = {
		bot,
		reads: 0,
		status,
		/** Answers for the next requests of the owner, and those requests. */
		answers: [] as { status?: number; json: unknown }[],
		calls: [] as { call: string; body: unknown }[],
		trial: { testers: [] as object[], orders: [] as object[] },
		managed: null as ManagedMock | null,
	};
	const bodies: Record<string, unknown>[] = [];
	const settings: unknown[] = [];
	const errors: string[] = [];
	page.on("pageerror", (error) => errors.push(error.message));
	const shop = {
		store_id: "a",
		organization_id: "org",
		name: "Atlas",
		slug: "atlas",
		time_zone: "Asia/Tashkent",
	};
	await page.route(origin + "/**", (route) => {
		const request = route.request();
		const { pathname } = new URL(request.url());
		if (!pathname.startsWith("/api/"))
			return route.fulfill({
				path: `apps/admin/dist${
					pathname.startsWith("/assets/") ? pathname : "/index.html"
				}`,
			});
		if (pathname === "/api/v1/stores")
			return route.fulfill({
				json: {
					stores: [{ ...shop, role: "owner", active: true, permissions }],
				},
			});
		if (pathname === "/api/v1/store") return route.fulfill({ json: shop });
		if (pathname === "/api/v1/stores/a/settings") {
			if (request.method() === "PATCH") settings.push(request.postDataJSON());
			return route.fulfill({
				json: {
					version: 1,
					layers: { storefront: { product_link: oldLink } },
				},
			});
		}
		if (pathname === "/api/v1/stores/a/media/uploads")
			return route.fulfill({ status: 201, json: { id: "media-1" } });
		if (pathname === "/api/v1/stores/a/media/media-1/complete")
			return route.fulfill({ json: { id: "media-1" } });
		if (pathname === "/api/v1/stores/a/bot/telegram")
			return live && "error" in live
				? route.fulfill({ status: live.status, json: { error: live.error } })
				: route.fulfill({ json: live });
		const action = pathname.split("/api/v1/stores/a/bot")[1];
		if (request.method() === "GET" && action === "/managed")
			return route.fulfill({
				json: { enabled: managedEnabled === true, request: state.managed },
			});
		if (action === "/managed" || action === "/managed/confirm") {
			state.calls.push({
				call: `${request.method()} ${action}`,
				body: request.postDataJSON(),
			});
			const answer = state.answers.shift();
			if (!answer) return route.abort();
			if (!answer.status || answer.status < 300) {
				if (action === "/managed/confirm")
					state.bot = (answer.json as Answer).bot;
				else {
					const next = (answer.json as { request: ManagedMock | null }).request;
					state.managed = next
						? { ...next, link: undefined, command: undefined }
						: null;
				}
			}
			return route.fulfill(answer);
		}
		if (request.method() === "GET" && action === "/test")
			return route.fulfill({ json: state.trial });
		if (request.method() === "POST" && action?.startsWith("/test/orders/")) {
			const body = request.postDataJSON();
			state.calls.push({ call: "POST " + action, body });
			state.trial.orders = state.trial.orders.map((row) => ({
				...row,
				status: body.status,
			}));
			return route.fulfill({
				json: { id: action.split("/").at(-1), status: body.status },
			});
		}

		if (action !== undefined && !["GET", "PATCH"].includes(request.method())) {
			state.calls.push({
				call: `${request.method()} ${action}`.trim(),
				body: request.postDataJSON(),
			});
			const answer = state.answers.shift();
			if (!answer) return route.abort();
			const next = answer.json as Answer;
			if (!action && !answer.status) state.bot = next.bot;
			return route.fulfill(answer);
		}
		if (action !== "") return route.fulfill({ json: {} });
		if (request.method() === "GET") {
			state.reads++;
			if (state.status)
				return route.fulfill({
					status: state.status,
					json: { error: { code: "NOT_FOUND" } },
				});
			return route.fulfill({
				json: { bot: state.bot, enabled, managed_enabled: managedEnabled },
			});
		}
		const body = request.postDataJSON();
		bodies.push(body);
		const result = settle(body);
		if ("error" in result)
			return route.fulfill({
				status: result.status,
				json: { error: result.error },
			});
		const { expected_version: _, ...change } = body;
		state.bot = {
			...(state.bot ?? saved),
			...change,
			version: (state.bot?.version ?? 0) + 1,
			...result,
		};
		return route.fulfill({
			json: { bot: state.bot, enabled, managed_enabled: managedEnabled },
		});
	});
	await page.goto(`${origin}${path}`);
	return { state, bodies, settings, errors };
}

const tab = (page: Page) =>
	page.locator("main").getByRole("link", { name: "Telegram bot" });
const width = (page: Page) =>
	page.evaluate(() => document.documentElement.scrollWidth);

for (const size of [390, 1440])
	test(`the seller changes the texts of the bot ${size}`, async ({ page }) => {
		await page.setViewportSize({ width: size, height: 900 });
		const { bodies, errors } = await open(page);
		await expect(tab(page)).toHaveAttribute("aria-current", "page");
		await expect(page.getByText("@atlas_bot")).toBeVisible();
		await expect(
			page.getByRole("link", { name: "Botni ochish" }),
		).toHaveAttribute("href", "https://t.me/atlas_bot");
		const save = button(page, "Saqlash");
		await expect(save).toBeDisabled();
		await page.getByLabel("Bot nomi (o‘zbekcha)").fill("  Atlas kiyim ");
		await expect(
			page.getByLabel("Salomlashish xabari (o‘zbekcha)"),
		).toHaveAttribute(
			"placeholder",
			"Assalomu alaykum! Atlas do‘koniga xush kelibsiz.",
		);
		await expect(
			page.getByLabel("Salomlashish xabari (ruscha)"),
		).toHaveAttribute(
			"placeholder",
			"Здравствуйте! Добро пожаловать в магазин «Atlas».",
		);
		await page.getByLabel("Salomlashish xabari (ruscha)").fill("Привет 👋");
		await expect(page.getByText("8/1000")).toBeVisible();
		await save.click();
		await expect(page.getByText("Saqlandi")).toBeVisible();
		// Only the changed fields are sent.
		expect(bodies).toEqual([
			{
				expected_version: 3,
				name_uz: "Atlas kiyim",
				welcome_ru: "Привет 👋",
			},
		]);
		await expect(page.getByLabel("Bot nomi (o‘zbekcha)")).toHaveValue(
			"Atlas kiyim",
		);
		await expect(save).toBeDisabled();
		await expect(page.getByRole("alert")).toHaveCount(0);
		expect(await width(page)).toBe(size);
		expect(errors).toEqual([]);
	});

test("a store without a bot explains how to get one", async ({ page }) => {
	await open(page, { bot: null });
	const main = page.locator("main");
	await expect(main).toContainText("Do‘koningizga bot ulanmagan");
	await expect(main).toContainText("Ulash uchun Tijoratchi bilan bog‘laning.");
	await expect(main.getByRole("textbox")).toHaveCount(0);
	await expect(page.getByRole("alert")).toHaveCount(0);
});

test("an employee without the permission sees no tab and no error", async ({
	page,
}) => {
	const { state } = await open(page, {
		permissions: ["store.read"],
		status: 403,
	});
	await expect(page.locator("main")).toContainText(
		"Bu sahifani do‘kon sozlamalarini o‘zgartira oladigan xodimlar ochadi.",
	);
	await expect(tab(page)).toHaveCount(0);
	await expect(page.getByRole("alert")).toHaveCount(0);
	expect(state.reads).toBe(0);
	await page.goto(`${origin}/settings`);
	await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
	await expect(tab(page)).toHaveCount(0);
	await expect(page.getByRole("alert")).toHaveCount(0);
});

test("the limits count characters and stop the save", async ({ page }) => {
	const { bodies } = await open(page);
	const save = button(page, "Saqlash");
	const name = page.getByLabel("Bot nomi (o‘zbekcha)");
	const menu = page.getByLabel("Do‘konni ochadigan tugma matni");
	for (const [input, limit] of [
		[name, 64],
		[page.getByLabel("Qisqa tavsif (ruscha)"), 120],
		[page.locator("[name=description_uz]"), 512],
		[page.getByLabel("Salomlashish xabari (o‘zbekcha)"), 1000],
		[menu, 32],
	] as const) {
		// An emoji has two UTF-16 units, and the server counts it as one character.
		await input.fill("😀".repeat(limit));
		await expect(input).not.toHaveAttribute("aria-invalid", "true");
		await expect(page.getByText(`${limit}/${limit}`)).toBeVisible();
		await expect(save).toBeEnabled();
		await input.fill("я".repeat(limit + 1));
		await expect(input).toHaveAttribute("aria-invalid", "true");
		await expect(page.getByText(`Ko‘pi bilan ${limit} ta belgi`)).toBeVisible();
		// The long text stays for the employee to shorten.
		await expect(input).toHaveValue("я".repeat(limit + 1));
		await expect(save).toBeDisabled();
		await button(page, "Bekor qilish").click();
	}
	for (const input of [name, menu]) {
		await input.fill("  ");
		await expect(page.getByText("Maydonni to‘ldiring")).toBeVisible();
		await expect(save).toBeDisabled();
		await button(page, "Bekor qilish").click();
	}
	expect(bodies).toEqual([]);
});

test("a partial failure names the items and sends them again", async ({
	page,
}) => {
	let limited = true;
	const { bodies } = await open(page, {
		settle: () =>
			limited
				? {
						pending: ["name_ru", "photo"],
						sync_error: "BOT_RATE_LIMITED",
						retry_at: "2026-12-23T12:30:00Z",
					}
				: { pending: [], sync_error: "", retry_at: null },
	});
	const russian = page.getByLabel("Bot nomi (ruscha)");
	await russian.fill("Атлас");
	await button(page, "Saqlash").click();
	const alert = page.getByRole("alert");
	await expect(alert).toContainText("Saqlangan, lekin hammasi Telegramga");
	await expect(alert.getByRole("listitem")).toHaveText([
		"Bot nomi (ruscha)",
		"Bot rasmi",
	]);
	await expect(alert).toContainText("vaqtincha chekladi");
	const time = await page.evaluate(() =>
		new Date("2026-12-23T12:30:00Z").toLocaleString("uz", {
			dateStyle: "short",
			timeStyle: "short",
		}),
	);
	await expect(alert).toContainText(time);
	await expect(alert).toBeFocused();
	await expect(russian).toHaveValue("Атлас");
	// A text that is not saved yet stays after the items are sent again.
	const short = page.getByLabel("Qisqa tavsif (ruscha)");
	await short.fill("Одежда");
	limited = false;
	await button(page, "Qayta yuborish").click();
	await expect(alert).toHaveCount(0);
	expect(bodies).toEqual([
		{ expected_version: 3, name_ru: "Атлас" },
		{ expected_version: 4 },
	]);
	await expect(short).toHaveValue("Одежда");
	await expect(button(page, "Saqlash")).toBeEnabled();
});

test("a revoked key tells the employee who replaces it", async ({ page }) => {
	await open(page, {
		bot: { ...saved, sync_error: "BOT_TOKEN_REVOKED", pending: ["menu"] },
	});
	const alert = page.getByRole("alert");
	await expect(alert).toContainText("Bot kaliti ishlamayapti");
	await expect(alert.getByRole("listitem")).toHaveText([
		"Do‘konni ochadigan tugma",
	]);
	await expect(button(page, "Qayta yuborish")).toHaveCount(0);
});

test("a stale version keeps the text and offers the new data", async ({
	page,
}) => {
	const { state, bodies } = await open(page, {
		settle: ({ expected_version }): Partial<Bot> | Refusal =>
			expected_version === 7
				? {}
				: { status: 409, error: { code: "STALE_BOT" } },
	});
	const name = page.getByLabel("Bot nomi (o‘zbekcha)");
	await name.fill("Mening nomim");
	state.bot = { ...saved, version: 7, name_uz: "Boshqa", menu_text: "Ochish" };
	await button(page, "Saqlash").click();
	const alert = page.getByRole("alert");
	await expect(alert).toContainText("boshqa joyda o‘zgardi");
	await expect(name).toHaveValue("Mening nomim");
	await alert.getByRole("button", { name: "Yangilash" }).click();
	await expect(alert).toHaveCount(0);
	await expect(name).toHaveValue("Mening nomim");
	await expect(page.getByLabel("Do‘konni ochadigan tugma matni")).toHaveValue(
		"Ochish",
	);
	await button(page, "Saqlash").click();
	await expect(page.getByText("Saqlandi")).toBeVisible();
	expect(bodies.at(-1)).toEqual({
		expected_version: 7,
		name_uz: "Mening nomim",
	});
});

test("a refused field is marked", async ({ page }) => {
	await open(page, {
		settle: () => ({
			status: 422,
			error: { code: "INVALID_BOT", field: "short_ru" },
		}),
	});
	const short = page.getByLabel("Qisqa tavsif (ruscha)");
	await short.fill("Одежда");
	await button(page, "Saqlash").click();
	await expect(
		page.getByText("Telegram bu matnni qabul qilmaydi"),
	).toBeVisible();
	await expect(short).toHaveAttribute("aria-invalid", "true");
	await expect(short).toHaveValue("Одежда");
	await short.fill("Обувь");
	await expect(short).not.toHaveAttribute("aria-invalid", "true");
	await expect(button(page, "Saqlash")).toBeEnabled();
});

test("upload a photo of the bot", async ({ page }) => {
	const { bodies } = await open(page, {
		settle: () => ({ photo_url: "https://cdn.test/bot.png" }),
	});
	await page.route("https://cdn.test/**", (route) =>
		route.fulfill({ contentType: "image/svg+xml", body: "<svg/>" }),
	);
	await expect(page.locator("form img")).toHaveCount(0);
	await expect(page.getByText(/BotFather’da qo‘yilgan rasm/)).toBeVisible();
	await page.getByLabel("Bot rasmi fayli").setInputFiles({
		name: "bot.png",
		mimeType: "image/png",
		buffer: Buffer.from("png"),
	});
	await button(page, "Saqlash").click();
	await expect(page.getByText("Saqlandi")).toBeVisible();
	expect(bodies).toEqual([{ expected_version: 3, photo_media: "media-1" }]);
	await expect(page.locator("form img")).toHaveAttribute(
		"src",
		"https://cdn.test/bot.png",
	);
	// Telegram has no empty bot photo here.
	await expect(button(page, "O‘chirish")).toHaveCount(0);
});

test("the page is in Russian too", async ({ page }) => {
	await page.addInitScript(() => localStorage.setItem("tezroq:lang", "ru"));
	await open(page, {
		bot: { ...saved, sync_error: "BOT_UNAVAILABLE", pending: ["short_ru"] },
	});
	const alert = page.getByRole("alert");
	await expect(alert).toContainText("не всё дошло до Telegram");
	await expect(alert.getByRole("listitem")).toHaveText([
		"Краткое описание (на русском)",
	]);
	await expect(page.getByLabel("Название бота (на узбекском)")).toHaveValue(
		"Atlas",
	);
	await expect(button(page, "Отправить ещё раз")).toBeVisible();
});

for (const size of [390, 1440])
	test(`the store data fills a field again ${size}`, async ({ page }, info) => {
		await page.setViewportSize({ width: size, height: 900 });
		const { bodies } = await open(page, {
			settle: () => ({ default_fields: ["name_uz", "short_uz"] }),
		});
		await page.route("https://cdn.test/**", (route) =>
			route.fulfill({ contentType: "image/svg+xml", body: "<svg/>" }),
		);
		const reset = (label: string) =>
			page.locator(`button[aria-description="${label}"]`);
		const short = page.getByLabel("Qisqa tavsif (o‘zbekcha)");
		await expect(page.getByText("14/120 · O‘zgartirilgan")).toBeVisible();
		await expect(page.getByText("5/64 · Standart")).toBeVisible();
		await expect(reset("Bot nomi (o‘zbekcha)")).toHaveCount(0);
		// The bot still has the old default, and the store data is new.
		await expect(
			page.getByText("6/32 · Do‘kon ma’lumoti o‘zgargan"),
		).toBeVisible();
		await reset("Qisqa tavsif (o‘zbekcha)").click();
		await expect(short).toHaveValue("Atlas — onlayn do‘kon.");
		await expect(reset("Qisqa tavsif (o‘zbekcha)")).toHaveCount(0);
		await button(page, "Do‘kon logotipini qo‘yish").click();
		await expect(page.locator("form img")).toHaveAttribute(
			"src",
			"https://cdn.test/logo.png",
		);
		await expect(page.getByText("Saqlanmagan o‘zgarishlar bor")).toBeVisible();
		expect(bodies).toEqual([]);
		expect(await width(page)).toBe(size);
		await page.screenshot({
			path: info.outputPath("defaults.png"),
			fullPage: true,
		});
		await button(page, "Saqlash").click();
		await expect(page.getByText("Saqlandi")).toBeVisible();
		expect(bodies).toEqual([
			{
				expected_version: 3,
				short_uz: "Atlas — onlayn do‘kon.",
				default_photo: true,
			},
		]);
	});

test("the seller compares the bot with Telegram and applies the saved data", async ({
	page,
}, info) => {
	const { bodies } = await open(page, {
		permissions: owner,
		enabled: true,
		live: {
			current: { name_uz: "BotFather nomi", menu_text: "Do‘kon" },
			differs: ["webhook", "name_uz"],
		},
	});
	const main = page.locator("main");
	await expect(main).toContainText("BotFather’da qo‘lda sozlash kerak");
	await page.getByLabel("Qisqa tavsif (ruscha)").fill("Одежда");
	await button(page, "Telegram bilan solishtirish").click();
	await expect(main).toContainText("Telegramda: BotFather nomi");
	await expect(main).toContainText("Bu yerda: Atlas");
	await expect(main).toContainText("Telegramda boshqa ma’lumot");
	expect(bodies).toEqual([]);
	await page.screenshot({
		path: info.outputPath("compare.png"),
		fullPage: true,
	});
	await button(page, "Telegram’da qo‘llash").click();
	await expect(button(page, "Telegram’da qo‘llash")).toHaveCount(0);
	expect(bodies).toEqual([
		{ expected_version: 3, apply: ["webhook", "name_uz"] },
	]);
	// A text that is not saved yet stays.
	await expect(page.getByLabel("Qisqa tavsif (ruscha)")).toHaveValue("Одежда");
});

test("a comparison without a difference or an answer", async ({ page }) => {
	await open(page, { live: { current: {}, differs: [] } });
	await button(page, "Telegram bilan solishtirish").click();
	await expect(page.getByText("Hammasi mos")).toBeVisible();
	await page.unrouteAll();
	await open(page, {
		live: { status: 409, error: { code: "BOT_TOKEN_REVOKED" } },
	});
	await button(page, "Telegram bilan solishtirish").click();
	await expect(page.getByRole("alert")).toContainText(
		"Bot kaliti ishlamayapti",
	);
});

const ready = { ...saved, has_main_app: true };
const cases = [
	{ name: "a ready bot", bot: ready, link: "https://t.me/atlas_bot?startapp=" },
	{ name: "a bot without the main app", bot: saved, link: "" },
	{ name: "no bot", bot: null, link: "" },
	{ name: "an API without bots", bot: 404, link: "" },
] as const;

for (const { name, bot, link } of cases) {
	test(`the store link with ${name}`, async ({ page }) => {
		const { settings } = await open(page, {
			path: "/settings",
			...(typeof bot === "number" ? { status: bot } : { bot }),
		});
		const manual = page.getByLabel("Telegramdagi do‘kon havolasi");
		const own = page.getByLabel("Do‘kon havolasi", { exact: true });
		const href = link ? `${link}atlas` : oldLink;
		await expect(link ? own : manual).toHaveValue(href);
		await expect(link ? manual : own).toHaveCount(0);
		await expect(
			page.getByRole("link", { name: "Ochib ko‘rish" }),
		).toHaveAttribute("href", href);
		await expect(page.getByRole("alert")).toHaveCount(0);
		await page.getByLabel("Qisqa tavsif").fill("Kiyimlar");
		await button(page, "Saqlash").click();
		await expect.poll(() => settings.length).toBe(1);
		// The saved link stays for a store that loses its bot.
		expect(settings[0]).toMatchObject({
			layers: {
				storefront: { product_link: oldLink, description: "Kiyimlar" },
			},
		});
	});

	test(`the product link with ${name}`, async ({ page }) => {
		await serve(page, { products: [shirt()], bot });
		await page.goto(`${origin}/products/shirt`);
		await page.getByLabel("Nomi").fill("Yangi ko‘ylak");
		await button(page, "O‘zgarishlarni saqlash").click();
		await expect(
			page.getByRole("link", { name: "Vitrinada ochish" }),
		).toHaveAttribute(
			"href",
			`${link || "https://t.me/demo_bot/shop?startapp="}atlas-chilonzor_shirt`,
		);
	});
}

const token = "7123456789:AAExampleExampleExampleExample";
const texts = {
	name_uz: "Eski bot",
	name_ru: "",
	short_uz: "",
	short_ru: "",
	description_uz: "",
	description_ru: "",
	menu_text: "",
};
const preview = {
	username: "atlas_bot",
	connected: false,
	in_use: true,
	has_webhook: true,
	foreign_webhook: true,
	webhook_host: "old.example.org",
	revision: "r1",
	current: { ...texts, has_photo: true },
	defaults: { ...texts, name_uz: "Atlas", photo: "initials", photo_url: "" },
};
const problem = (status: number, code: string) => ({
	status,
	json: { error: { code } },
});

for (const size of [390, 1440])
	test(`the owner connects, replaces and disconnects a bot ${size}`, async ({
		page,
	}, info) => {
		await page.setViewportSize({ width: size, height: 900 });
		const { state, errors } = await open(page, {
			bot: null,
			permissions: owner,
			enabled: true,
		});
		const main = page.locator("main");
		const field = page.getByLabel("Bot kaliti");
		const shot = async (name: string) => {
			expect(await width(page)).toBe(size);
			await page.screenshot({
				path: info.outputPath(`${name}.png`),
				fullPage: true,
			});
		};
		await expect(main).toContainText("Botingizni ulang");
		await expect(field).toHaveAttribute("type", "password");
		await shot("empty");

		// Another service has the bot, so nothing changes before the owner agrees.
		state.answers.push({ status: 200, json: preview });
		await field.fill(token);
		await button(page, "Botni tekshirish").click();
		await expect(page.getByRole("alert")).toContainText(
			"boshqa xizmatga ulangan (old.example.org)",
		);
		const connect = page.getByRole("button", { name: "Ulash", exact: true });
		await expect(connect).toBeDisabled();
		await page.getByLabel(/roziman/).check();
		await shot("preview");
		// The bot changed after the preview, so the owner must look again.
		state.answers.push(problem(409, "BOT_IN_USE"));
		await connect.click();
		await expect(page.getByRole("alert")).toContainText("shu orada o‘zgardi");
		await expect(field).toHaveValue("");
		state.answers.push(
			{ status: 200, json: { ...preview, revision: "r2" } },
			{ json: { bot: saved, enabled: true } },
		);
		await field.fill(token);
		await button(page, "Botni tekshirish").click();
		await page.getByLabel(/roziman/).check();
		await connect.click();
		await expect(main).toContainText("@atlas_bot");
		await shot("connected");

		// A new token of the same bot changes nothing else, so it needs no question.
		state.answers.push(
			{
				status: 200,
				json: { ...preview, connected: true, foreign_webhook: false },
			},
			{ json: { bot: saved, enabled: true } },
		);
		await button(page, "Bot kalitini almashtirish").click();
		await field.fill(token);
		await button(page, "Botni tekshirish").click();
		await expect(button(page, "Bot kalitini almashtirish")).toBeVisible();

		const dialog = page.getByRole("alertdialog");
		await button(page, "Botni uzish").click();
		await expect(dialog).toContainText(
			"Do‘kon, mahsulotlar va buyurtmalar saqlanadi",
		);
		state.answers.push({ json: { bot: null, enabled: true, cleaned: false } });
		await dialog.getByRole("button", { name: "Uzish" }).click();
		await expect(dialog).toBeHidden();
		await expect(page.getByRole("alert")).toContainText(
			"Telegram buni tasdiqlamadi",
		);
		await expect(field).toBeVisible();
		const choice = { token, texts: false, photo: false };
		expect(state.calls).toEqual([
			{ call: "POST /preview", body: { token } },
			{ call: "PUT", body: { ...choice, revision: "r1" } },
			{ call: "POST /preview", body: { token } },
			{ call: "PUT", body: { ...choice, revision: "r2" } },
			{ call: "POST /preview", body: { token } },
			{ call: "PUT", body: { ...choice, revision: "r1" } },
			{ call: "DELETE", body: null },
		]);
		expect(
			await page.evaluate(
				(text) =>
					document.documentElement.outerHTML.includes(text) ||
					JSON.stringify([{ ...localStorage }, { ...sessionStorage }]).includes(
						text,
					),
				token,
			),
		).toBe(false);
		expect(errors).toEqual([]);
	});

test("only the owner sees the connection, and only when the API can do it", async ({
	page,
}) => {
	for (const [permissions, enabled, text] of [
		[admin, true, "Uni do‘kon egasi ulaydi."],
		[owner, false, "Ulash uchun Tijoratchi bilan bog‘laning."],
	] as const) {
		await open(page, { bot: null, permissions: [...permissions], enabled });
		await expect(page.locator("main")).toContainText(text);
		await expect(page.getByLabel("Bot kaliti")).toHaveCount(0);
		await page.unrouteAll();
	}
	await open(page, { permissions: admin, enabled: true });
	await expect(page.getByText("@atlas_bot")).toBeVisible();
	await expect(button(page, "Botni uzish")).toHaveCount(0);
	await expect(button(page, "Sinov havolasini olish")).toHaveCount(0);
});

test("only the owner takes the webhook back", async ({ page }) => {
	const lost = {
		...saved,
		sync_error: "BOT_REJECTED",
		foreign_webhook: true,
		pending: ["webhook"],
	};
	const live = { current: {}, differs: ["webhook"] };
	await open(page, { bot: lost, live, permissions: admin, enabled: true });
	const alert = page.getByRole("alert");
	await expect(alert).toContainText("faqat do‘kon egasi qaytara oladi");
	await expect(alert.getByRole("button")).toHaveCount(0);
	await button(page, "Telegram bilan solishtirish").click();
	await expect(page.locator("main")).toContainText(
		"Bot xabarlarini shu yerga faqat do‘kon egasi qaytara oladi",
	);
	await expect(button(page, "Telegram’da qo‘llash")).toHaveCount(0);
	await page.unrouteAll();
	const { bodies } = await open(page, {
		bot: lost,
		permissions: owner,
		enabled: true,
		settle: () => ({ sync_error: "", foreign_webhook: false, pending: [] }),
	});
	await expect(alert).toContainText("o‘sha xizmat xabar olmay qoladi");
	await button(page, "Bot xabarlarini shu yerga qaytarish").click();
	await expect(alert).toHaveCount(0);
	expect(bodies).toEqual([{ expected_version: 3, apply: ["webhook"] }]);
});

for (const [size, ru] of [
	[390, false],
	[1440, true],
] as const)
	test(`the owner tests the store as a buyer ${size}`, async ({
		page,
	}, info) => {
		await page.setViewportSize({ width: size, height: 900 });
		if (ru)
			await page.addInitScript(() => localStorage.setItem("tezroq:lang", "ru"));
		const { state } = await open(page, { permissions: owner, enabled: true });
		const main = page.locator("main");
		const start = button(
			page,
			ru ? "Получить ссылку для проверки" : "Sinov havolasini olish",
		);
		state.answers.push(problem(409, "BOT_NOT_READY"));
		await start.click();
		await expect(page.getByRole("alert")).toContainText(
			ru ? "ещё не полностью подключён" : "hali Telegramga to‘liq ulanmagan",
		);
		const url = "https://t.me/atlas_bot?start=test_CODE";
		state.answers.push({
			status: 200,
			json: { url, expires_at: "2026-12-24T10:10:00Z" },
		});
		await start.click();
		await expect(
			page.getByRole("link", { name: ru ? "Открыть в боте" : "Botda ochish" }),
		).toHaveAttribute("href", url);
		state.trial = {
			testers: [{ name: "Ali Valiyev", expires_at: "2026-12-25T10:00:00Z" }],
			orders: [
				{
					id: "practice-1",
					status: "pending",
					total_minor: "26400000",
					currency: "UZS",
					delivery: true,
					created_at: "2026-12-24T10:05:00Z",
				},
			],
		};
		await expect(main).toContainText("Ali Valiyev", { timeout: 10_000 });
		await expect(main).toContainText(/264\s000/);
		const stages = [
			["pending", "confirmed", ru ? "Подтвердить" : "Tasdiqlash"],
			[
				"confirmed",
				"processing",
				ru ? "Начать подготовку" : "Tayyorlashni boshlash",
			],
			["processing", "ready", ru ? "Готов" : "Tayyor"],
			["ready", "completed", ru ? "Завершить" : "Yakunlash"],
		];
		for (const [expected, status, action] of stages) {
			await button(page, action).click();
			await expect
				.poll(() =>
					state.calls.some(
						(c) =>
							c.call === "POST /test/orders/practice-1" &&
							JSON.stringify(c.body) ===
								JSON.stringify({ expected_status: expected, status }),
					),
				)
				.toBe(true);
		}
		await expect(main).toContainText(ru ? "Завершён" : "Yakunlangan");

		expect(await width(page)).toBe(size);
		await page.screenshot({
			path: info.outputPath("trial.png"),
			fullPage: true,
		});
		state.trial = { ...state.trial, testers: [] };
		state.answers.push({ status: 200, json: { testers: [] } });
		await button(page, ru ? "Завершить проверку" : "Sinovni tugatish").click();
		await expect(main).not.toContainText("Ali Valiyev");
		await expect(start).toBeVisible();
		expect(state.calls.map((x) => x.call)).toEqual([
			"POST /test",
			"POST /test",
			...Array(4).fill("POST /test/orders/practice-1"),
			"DELETE /test",
		]);
	});

for (const [size, ru] of [
	[360, false],
	[390, true],
	[1440, false],
] as const)
	test(`managed bot creation remains owner-confirmed ${size} ${ru ? "RU" : "UZ"}`, async ({
		page,
	}, info) => {
		await page.setViewportSize({ width: size, height: 900 });
		if (ru)
			await page.addInitScript(() => localStorage.setItem("tezroq:lang", "ru"));
		const { state, errors } = await open(page, {
			bot: null,
			permissions: owner,
			enabled: true,
			managedEnabled: true,
		});
		const t = (uz: string, russian: string) => (ru ? russian : uz);
		await expect(page.getByLabel(t("Bot nomi", "Название бота"))).toHaveValue(
			"Atlas",
		);
		await page
			.getByLabel(t("Bot foydalanuvchi nomi", "Имя пользователя бота"))
			.fill("atlas");
		await expect(
			button(
				page,
				t("Telegram’da yaratishni boshlash", "Начать создание в Telegram"),
			),
		).toBeDisabled();
		await page
			.getByLabel(t("Bot foydalanuvchi nomi", "Имя пользователя бота"))
			.fill("atlas_bot");
		const awaiting: ManagedMock = {
			id: "request-1",
			state: "awaiting",
			suggested_username: "atlas_bot",
			expires_at: "2026-12-27T09:00:00Z",
		};
		state.answers.push({
			status: 201,
			json: {
				enabled: true,
				request: {
					...awaiting,
					link: "https://t.me/manager_bot?start=manage_TEST",
					command: "/manage SYNTHETIC",
				},
			},
		});
		await button(
			page,
			t("Telegram’da yaratishni boshlash", "Начать создание в Telegram"),
		).click();
		await expect(
			page.getByRole("link", {
				name: t("Telegram botini ochish", "Открыть Telegram-бота"),
			}),
		).toHaveAttribute("href", "https://t.me/manager_bot?start=manage_TEST");
		await expect(
			page.getByText("/manage SYNTHETIC", { exact: true }),
		).toBeVisible();
		expect(await width(page)).toBe(size);
		await page.screenshot({
			path: info.outputPath("managed-proof.png"),
			fullPage: true,
		});
		await expect(
			button(page, t("Shu botni ulash", "Подключить этого бота")),
		).toHaveCount(0);
		state.managed = { ...awaiting, state: "ready" };
		await expect(
			page.getByText(
				t(
					"Telegram’da yaratish tugmasini bosing.",
					"Нажмите кнопку создания в Telegram.",
				),
				{ exact: false },
			),
		).toBeVisible({ timeout: 10000 });
		state.managed = {
			...awaiting,
			state: "candidate",
			candidate_id: "7123456789",
			candidate_username: "atlas_bot",
		};
		await expect(
			button(page, t("Shu botni ulash", "Подключить этого бота")),
		).toBeVisible({ timeout: 10000 });
		expect(state.calls).toHaveLength(1);
		state.answers.push({
			status: 200,
			json: {
				bot: { ...saved, pending: ["menu"], sync_error: "BOT_UNAVAILABLE" },
				enabled: true,
			},
		});
		await button(page, t("Shu botni ulash", "Подключить этого бота")).click();
		await expect(
			page.getByText("@atlas_bot", { exact: false }).first(),
		).toBeVisible();
		expect(state.calls.map((c) => c.call)).toEqual([
			"POST /managed",
			"POST /managed/confirm",
		]);
		expect(state.calls[1].body).toEqual({
			id: "request-1",
			bot_id: "7123456789",
		});
		expect(errors).toEqual([]);
	});

test("managed creation can be cancelled and manual token connection remains", async ({
	page,
}) => {
	const { state } = await open(page, {
		bot: null,
		permissions: owner,
		enabled: true,
		managedEnabled: true,
	});
	await page.getByLabel("Bot foydalanuvchi nomi").fill("atlas_bot");
	state.answers.push({
		status: 201,
		json: {
			enabled: true,
			request: {
				id: "request-1",
				state: "awaiting",
				suggested_username: "atlas_bot",
				expires_at: "2026-12-27T09:00:00Z",
				command: "/manage SYNTHETIC",
				link: "https://t.me/manager_bot?start=manage_TEST",
			},
		},
	});
	await button(page, "Telegram’da yaratishni boshlash").click();
	await expect(
		page.getByText("/manage SYNTHETIC", { exact: true }),
	).toBeVisible();
	state.answers.push({ status: 200, json: { enabled: true, request: null } });
	await button(page, "So‘rovni bekor qilish").click();
	await expect(page.getByLabel("Bot foydalanuvchi nomi")).toBeVisible();
	await button(page, "Mavjud botni ulash").click();
	await expect(page.getByLabel("Bot kaliti")).toHaveAttribute(
		"type",
		"password",
	);
	expect(state.calls.map((c) => c.call)).toEqual([
		"POST /managed",
		"DELETE /managed",
	]);
});
