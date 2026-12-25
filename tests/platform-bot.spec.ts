import { expect, type Page, test } from "@playwright/test";

const origin = "https://platform.test";
const id = "11111111-1111-4111-8111-111111111111";
const token = "7123456789:AAExampleExampleExampleExample";
const store = {
	store_id: id,
	name: "Atlas",
	slug: "atlas",
	owner: "owner@example.org",
	currency: "UZS",
	created_at: "2026-01-02T00:00:00Z",
	suspended_at: null,
	suspended_reason: null,
	product_limit: null,
	monthly_product_limit: null,
	products: 3,
	last_order_at: null,
	sales_minor: "12500000",
	orders: 2,
	created_products: 4,
	created_products_month: 1,
	until: "2026-03-10",
	owners: [{ email: "owner@example.org", name: "" }],
	days: [],
	accesses: [],
};
const bot = {
	bot_id: "7123456789",
	username: "atlas_bot",
	app_url: "https://app.example.org/?bot=7123456789",
	has_main_app: true,
	version: 1,
	name_uz: "",
	name_ru: "",
	short_uz: "",
	short_ru: "",
	description_uz: "",
	description_ru: "",
	welcome_uz: "",
	welcome_ru: "",
	menu_text: "",
	photo_media: "",
	photo_url: "",
	synced_at: "2026-03-10T08:00:00Z",
	sync_error: "",
	retry_at: null,
	pending: [] as string[],
};
const texts = {
	name_uz: "Atlas",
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
	in_use: false,
	has_webhook: false,
	current: { ...texts, has_photo: false },
	defaults: {
		...texts,
		short_uz: "Atlas — onlayn do‘kon.",
		description_uz: "Atlas — onlayn do‘kon.",
		menu_text: "Do‘konni ochish",
		photo: "initials",
		photo_url: "",
	},
};
type Answer = { status?: number; json: unknown };
const refuse = (status: number, code: string, body = {}): Answer => ({
	status,
	json: { error: { code }, ...body },
});

/** Serves the store page. `answers` holds the next answer of each bot write. */
async function open(page: Page, first: unknown) {
	const server = {
		bot: first,
		answers: [] as Answer[],
		writes: [] as { call: string; body: unknown }[],
	};
	await page.route(`${origin}/**`, (route) => {
		const request = route.request();
		const path = new URL(request.url()).pathname;
		if (path.startsWith(`/api/v1/platform/stores/${id}/bot`)) {
			if (request.method() === "GET")
				return route.fulfill({ json: { bot: server.bot } });
			server.writes.push({
				call: `${request.method()} ${path.split(id)[1]}`,
				body: request.postDataJSON(),
			});
			const answer = server.answers.shift();
			if (!answer) return route.abort();
			if (!answer.status) server.bot = (answer.json as { bot: unknown }).bot;
			return route.fulfill(answer);
		}
		if (path === `/api/v1/platform/stores/${id}`)
			return route.fulfill({ json: store });
		if (path === "/api/v1/platform/overview")
			return route.fulfill({
				json: {
					refreshed_at: null,
					until: "2026-03-10",
					stores: { total: 1, active: 1, new: 0, suspended: 0 },
					totals: [],
					days: [],
					top: [],
					quiet: [],
				},
			});
		if (path.startsWith("/api/")) return route.fulfill({ json: {} });
		const file = path.slice("/platform".length);
		return route.fulfill({
			path: `apps/platform/dist${file.startsWith("/assets/") ? file : "/index.html"}`,
		});
	});
	await page.goto(`${origin}/platform/stores/${id}`);
	const card = page.locator("section").filter({
		has: page.getByRole("heading", { name: /^Telegram[ -](bot|бот)$/ }),
	});
	await expect(card).toBeVisible();
	return { server, card };
}
async function fits(page: Page, width: number) {
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
		width,
	);
}

for (const width of [390, 1440]) {
	test(`connect, replace and disconnect a bot ${width}`, async ({
		page,
	}, info) => {
		await page.setViewportSize({ width, height: 900 });
		const { server, card } = await open(page, null);
		const shot = async (name: string) => {
			await fits(page, width);
			await card.scrollIntoViewIfNeeded();
			await page.screenshot({
				path: info.outputPath(`${name}.png`),
				fullPage: true,
			});
		};
		const field = card.getByLabel("Bot kaliti");
		const check = card.getByRole("button", { name: "Botni tekshirish" });
		const connect = card.getByRole("button", { name: "Ulash", exact: true });
		await expect(card.getByText("/newbot")).toBeVisible();
		const warning = card.getByText(/bot xabarlarini olmay qoladi/);
		await expect(warning).toBeVisible();
		await expect(warning).toContainText(
			"u xizmat bot xabarlarini olmay qoladi",
		);
		await expect(field).toHaveAttribute("type", "password");
		await expect(field).toHaveAttribute("autocomplete", "off");
		await expect(check).toBeDisabled();
		await shot("empty");

		// Nothing changes before the admin sees the new data and agrees.
		server.answers.push({ status: 200, json: preview });
		await field.fill(` ${token} `);
		await check.click();
		await expect(
			card.getByText("Do‘kondan: Atlas — onlayn do‘kon."),
		).toHaveCount(2);
		await expect(card.getByLabel(/Nom va tavsiflarni/)).toBeChecked();
		await expect(card.getByLabel(/Rasmni do‘kon/)).toBeChecked();
		await expect(card.getByLabel(/roziman/)).toHaveCount(0);
		await shot("preview");
		server.answers.push({ json: { bot: { ...bot, has_main_app: false } } });
		await connect.click();
		await expect(
			card.getByRole("link", { name: "@atlas_bot" }),
		).toHaveAttribute("href", "https://t.me/atlas_bot");
		await expect(card.getByText("Ishlayapti")).toBeVisible();
		await expect(card.getByText("10.03.2026, 13:00")).toBeVisible();
		await expect(card.getByText(bot.app_url)).toBeVisible();
		await shot("connected");

		await card.getByRole("button", { name: "Tokenni almashtirish" }).click();
		await expect(field).toHaveValue("");
		await shot("replace");
		// A bot that worked before keeps its data until the admin agrees.
		server.answers.push({
			status: 200,
			json: {
				...preview,
				username: "yangi_bot",
				in_use: true,
				has_webhook: true,
				current: {
					...texts,
					name_uz: "Eski bot",
					description_uz: "Eski tavsif",
					has_photo: true,
				},
			},
		});
		await field.fill("8:new");
		await check.click();
		await expect(card.getByRole("alert")).toContainText("boshqa xizmatga");
		await expect(card.getByText("Hozir: Eski tavsif")).toBeVisible();
		await expect(card.getByText("Hozir: rasm bor")).toBeVisible();
		await expect(card.getByLabel(/Nom va tavsiflarni/)).not.toBeChecked();
		const replace = card.getByRole("button", {
			name: "Almashtirish",
			exact: true,
		});
		await expect(replace).toBeDisabled();
		await card.getByLabel(/Rasmni do‘kon/).check();
		await card.getByLabel(/roziman/).check();
		await shot("preview-in-use");
		server.answers.push({
			json: { bot: { ...bot, bot_id: "8", username: "yangi_bot" } },
		});
		await replace.click();
		await expect(card.getByRole("link", { name: "@yangi_bot" })).toBeVisible();
		await expect(field).toHaveCount(0);
		await expect(card.getByText("Main Mini App yoqilmagan")).toHaveCount(0);

		const dialog = page.getByRole("alertdialog");
		await card.getByRole("button", { name: "Uzish" }).click();
		await expect(dialog).toContainText("@yangi_bot orqali do‘konni ocholmaydi");
		await expect(dialog).toContainText("Umumiy bot ishlayveradi");
		// An open dialog hides the card from role locators, so do not scroll to it.
		await fits(page, width);
		await page.screenshot({ path: info.outputPath("disconnect.png") });
		await dialog.getByRole("button", { name: "Bekor qilish" }).click();
		await expect(dialog).toBeHidden();
		server.answers.push({ json: { bot: null, cleaned: false } });
		await card.getByRole("button", { name: "Uzish" }).click();
		await dialog.getByRole("button", { name: "Uzish" }).click();
		await expect(dialog).toBeHidden();
		await expect(card.getByRole("alert")).toContainText(
			"Telegram tozalashni tasdiqlamadi",
		);
		await expect(check).toBeVisible();
		await fits(page, width);
		expect(server.writes).toEqual([
			{ call: "POST /bot/preview", body: { token } },
			{
				call: "PUT /bot",
				body: { token, texts: true, photo: true, confirm: false },
			},
			{ call: "POST /bot/preview", body: { token: "8:new" } },
			{
				call: "PUT /bot",
				body: { token: "8:new", texts: false, photo: true, confirm: true },
			},
			{ call: "DELETE /bot", body: null },
		]);
	});

	test(`sync errors and pending items ${width}`, async ({ page }, info) => {
		await page.setViewportSize({ width, height: 900 });
		const { server, card } = await open(page, {
			...bot,
			has_main_app: false,
			sync_error: "BOT_RATE_LIMITED",
			retry_at: "2026-03-10T09:30:00Z",
			pending: ["webhook", "name_ru"],
		});
		await expect(card.getByText("Xato bor")).toBeVisible();
		const notice = card.getByRole("alert");
		await expect(notice).toContainText("10.03.2026, 14:30 dan keyin");
		await expect(notice).toContainText("xabarlarni qabul qilish, nom (ruscha)");
		await fits(page, width);
		await card.scrollIntoViewIfNeeded();
		await page.screenshot({
			path: info.outputPath("sync-error.png"),
			fullPage: true,
		});

		const check = card.getByRole("button", { name: "Qayta tekshirish" });
		server.answers.push({
			json: { bot: { ...bot, sync_error: "BOT_TOKEN_REVOKED" } },
		});
		await check.click();
		await expect(card.getByText("Ishlamayapti", { exact: true })).toBeVisible();
		await expect(notice).toContainText("Token bekor qilingan");

		server.answers.push({ json: { bot: { ...bot, pending: ["photo"] } } });
		await check.click();
		await expect(
			card.getByText("Yakunlanmagan", { exact: true }),
		).toBeVisible();
		await expect(notice).toContainText("Telegram’ga hali yetmagan: rasm.");

		server.answers.push({ json: { bot } });
		await check.click();
		await expect(card.getByText("Tekshirildi, hammasi joyida")).toBeVisible();
		await expect(notice).toHaveCount(0);

		server.answers.push(refuse(503, "BOT_UNAVAILABLE"));
		await check.click();
		await expect(notice).toContainText("Telegram javob bermadi");
		expect(server.writes.every((w) => w.call === "POST /bot/sync")).toBe(true);
	});
}

test("each refusal has its own message and the token is gone", async ({
	page,
}) => {
	const { server, card } = await open(page, null);
	const field = card.getByLabel("Bot kaliti");
	const messages = new Set<string>();
	for (const [answer, text] of [
		[refuse(422, "BOT_TOKEN_INVALID"), "Kalit noto‘g‘ri yoki eskirgan"],
		[
			refuse(409, "BOT_TAKEN", { store: "Navro‘z" }),
			"Bu bot boshqa do‘konga ulangan",
		],
		[refuse(503, "BOTS_DISABLED"), "do‘kon botlari yoqilmagan"],
		[refuse(503, "BOT_UNAVAILABLE"), "Telegram javob bermadi"],
		[refuse(429, "BOT_RATE_LIMITED"), "vaqtincha chekladi"],
	] as const) {
		server.answers.push(answer);
		await field.fill(token);
		await card.getByRole("button", { name: "Botni tekshirish" }).click();
		const alert = card.getByRole("alert");
		await expect(alert).toContainText(text);
		await expect(card.getByText(text)).toHaveCount(1);
		await expect(field).toHaveValue("");
		// The key of a passing problem is correct, so the person pastes it again.
		await expect(
			alert.getByText("Kalit saqlanmadi, uni qayta qo‘ying."),
		).toHaveCount(answer.status === 429 || text.includes("javob") ? 1 : 0);
		messages.add(await alert.innerText());
	}
	expect(messages.size).toBe(5);
	// Without an answer the request fails and the token is not kept for a retry.
	await field.fill(token);
	await card.getByRole("button", { name: "Botni tekshirish" }).click();
	await expect(card.getByRole("alert")).toContainText("Tarmoq ulanishini");
	await expect(field).toHaveValue("");
	const kept = await page.evaluate(
		(text) =>
			document.documentElement.outerHTML.includes(text) ||
			JSON.stringify([{ ...localStorage }, { ...sessionStorage }]).includes(
				text,
			),
		token,
	);
	expect(kept).toBe(false);
});

test("a new token of the same bot needs no choice", async ({ page }) => {
	const { server, card } = await open(page, bot);
	await card.getByRole("button", { name: "Tokenni almashtirish" }).click();
	server.answers.push(
		{ status: 200, json: { ...preview, connected: true, in_use: true } },
		{ json: { bot } },
	);
	await card.getByLabel("Bot kaliti").fill(token);
	await card.getByRole("button", { name: "Botni tekshirish" }).click();
	await expect(
		card.getByRole("button", { name: "Qayta tekshirish" }),
	).toBeVisible();
	expect(server.writes.map((write) => write.call)).toEqual([
		"POST /bot/preview",
		"PUT /bot",
	]);
});

test("a refused or cancelled connection asks for the token again", async ({
	page,
}) => {
	const { server, card } = await open(page, null);
	const field = card.getByLabel("Bot kaliti");
	const check = card.getByRole("button", { name: "Botni tekshirish" });
	for (const cancel of [true, false]) {
		server.answers.push({ status: 200, json: preview });
		await field.fill(token);
		await check.click();
		if (cancel) await card.getByRole("button", { name: "Orqaga" }).click();
		else {
			server.answers.push(refuse(409, "BOT_IN_USE"));
			await card.getByRole("button", { name: "Ulash", exact: true }).click();
			await expect(card.getByRole("alert")).toContainText(
				"Bot sozlamalari shu orada o‘zgardi",
			);
		}
		await expect(field).toHaveValue("");
	}
	expect(server.writes).toHaveLength(3);
});

test("a bot that another admin removed returns the connect form", async ({
	page,
}) => {
	const { server, card } = await open(page, bot);
	const check = card.getByRole("button", { name: "Qayta tekshirish" });
	await expect(check).toBeVisible();
	server.bot = null;
	server.answers.push(refuse(404, "BOT_NOT_FOUND"));
	await check.click();
	await expect(card.getByLabel("Bot kaliti")).toBeVisible();
});

test("the card is in Russian too", async ({ page }) => {
	await page.addInitScript(() => localStorage.setItem("tezroq:lang", "ru"));
	const { card } = await open(page, {
		...bot,
		sync_error: "BOT_REJECTED",
		pending: ["menu"],
	});
	await expect(card.getByRole("alert")).toContainText(
		"Ещё не передано в Telegram: кнопка меню.",
	);
	await card.getByRole("button", { name: "Отключить" }).click();
	await expect(page.getByRole("alertdialog")).toContainText(
		"Общий бот продолжит работать",
	);
});

test("a new token does not replace a foreign webhook without a confirmation", async ({
	page,
}) => {
	const { server, card } = await open(page, {
		...bot,
		sync_error: "BOT_REJECTED",
		foreign_webhook: true,
		pending: ["webhook"],
	});
	await expect(card.getByRole("alert")).toContainText(
		"webhook’ini boshqa xizmat egallagan",
	);
	await card.getByRole("button", { name: "Tokenni almashtirish" }).click();
	server.answers.push({
		status: 200,
		json: {
			...preview,
			connected: true,
			in_use: true,
			has_webhook: true,
			foreign_webhook: true,
			webhook_host: "old.example.org",
			revision: "r1",
		},
	});
	await card.getByLabel("Bot kaliti").fill(token);
	await card.getByRole("button", { name: "Botni tekshirish" }).click();
	await expect(card.getByText(/old\.example\.org/)).toBeVisible();
	await expect(card.getByLabel(/Nom va tavsiflarni/)).toHaveCount(0);
	const replace = card.getByRole("button", {
		name: "Almashtirish",
		exact: true,
	});
	await expect(replace).toBeDisabled();
	await card.getByLabel(/roziman/).check();
	server.answers.push({ json: { bot } });
	await replace.click();
	await expect(card.getByText("Ishlayapti")).toBeVisible();
	expect(server.writes.at(-1)).toEqual({
		call: "PUT /bot",
		body: { token, texts: false, photo: false, confirm: true, revision: "r1" },
	});
});
