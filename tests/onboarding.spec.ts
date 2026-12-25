import { expect, type Page, test } from "@playwright/test";
import { salesState } from "./sales-mock";

const origin = "https://onboarding.test";
const shop = "a";
async function serve(page: Page, managed: boolean) {
	const state = {
		enabled: true,
		required: true,
		domain: "example.org",
		slug: "store-draft",
		suggested: "atlas-market",
		address_set: false,
		complete: false,
		skipped: false,
		alternatives: [] as string[],
		bot_ready: false,
		main_app: false,
	};
	let candidate: Record<string, unknown> | null = null;
	let previewCount = 0;
	await page.route(origin + "/**", async (route) => {
		const req = route.request(),
			url = new URL(req.url()),
			path = url.pathname;
		if (!path.startsWith("/api/v1/"))
			return route.fulfill({
				path:
					"apps/admin/dist" +
					(path.startsWith("/assets/") ? path : "/index.html"),
			});
		const name = path.slice(8);
		if (name.startsWith("auth/")) return route.fulfill({ status: 204 });
		if (name === "stores")
			return route.fulfill({
				json: {
					stores: [
						{
							store_id: shop,
							organization_id: "org",
							name: "Atlas Market",
							role: "owner",
							active: true,
							setup: "done",
							slug: state.slug,
						},
					],
				},
			});
		if (name === `stores/${shop}/onboarding`) {
			if (req.method() === "GET") {
				const slug = url.searchParams.get("slug");
				return route.fulfill({
					json:
						slug === null
							? state
							: {
									...state,
									available:
										slug === "atlas-market" || slug === "atlas-market-2",
									availability:
										slug === "admin"
											? "invalid"
											: slug === "atlas-market" || slug === "atlas-market-2"
												? "available"
												: "taken",
									alternatives: ["atlas-market-2"],
								},
				});
			}
			const body = req.postDataJSON();
			if (body.action === "claim") {
				state.slug = body.slug;
				state.address_set = true;
			}
			if (body.action === "skip") {
				state.complete = true;
				state.skipped = true;
			}
			return route.fulfill({ json: state });
		}
		if (name === `stores/${shop}/bot`)
			return route.fulfill({
				json: { enabled: true, managed_enabled: managed, bot: null },
			});
		if (name === `stores/${shop}/bot/preview`) {
			previewCount++;
			return route.fulfill({
				status: 422,
				json: { error: { code: "BOT_TOKEN_INVALID" } },
			});
		}
		if (name === `stores/${shop}/bot/managed`) {
			if (req.method() === "POST")
				candidate = {
					id: "r",
					state: "awaiting",
					suggested_username: "atlas_market_bot",
					expires_at: "2027-01-01T00:00:00Z",
				};
			if (req.method() === "DELETE") candidate = null;
			return route.fulfill({ json: { enabled: managed, request: candidate } });
		}
		if (name === `stores/${shop}/setup`)
			return route.fulfill({
				json: {
					version: 3,
					answers: {
						industry: "clothing",
						preparation: "ready",
						purchase: "self",
					},
					completed_at: "2026-12-25T01:00:00Z",
				},
			});
		if (name === `stores/${shop}/sales-state`)
			return route.fulfill({
				json: salesState({ state: "draft", path: "direct" }),
			});
		if (name === `stores/${shop}/dashboard`)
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
	return { state, previews: () => previewCount };
}

for (const width of [360, 390, 1440]) {
	test(`address draft / manual bot / skip ${width}`, async ({ page }, info) => {
		await page.setViewportSize({ width, height: 820 });
		const { state, previews } = await serve(page, false);
		await page.goto(origin);
		const field = page.getByRole("textbox", { name: "Do‘kon manzili" });
		await expect(field).toHaveValue("atlas-market");
		await field.fill("admin");
		await expect(
			page.getByText("Bu nomdan foydalanib bo‘lmaydi."),
		).toBeVisible();
		await page.reload();
		await expect(field).toHaveValue("admin");
		await page
			.getByRole("button", { name: "atlas-market-2", exact: true })
			.click();
		await expect(page.getByText("Manzil bo‘sh")).toBeVisible();
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth),
		).toBe(width);
		await page.screenshot({
			path: info.outputPath(`address-${width}.png`),
			fullPage: true,
		});
		await page.getByRole("button", { name: "Manzilni saqlash" }).click();
		await expect(
			page.getByRole("heading", { name: "Telegram botni ulash" }),
		).toBeVisible();
		expect(state.slug).toBe("atlas-market-2");
		await expect(
			page.getByRole("button", { name: "Yangi bot yaratish" }),
		).toHaveCount(0);
		await page.screenshot({
			path: info.outputPath(`telegram-${width}.png`),
			fullPage: true,
		});
		await page.getByRole("button", { name: /Mavjud botni ulash/ }).click();
		await page.getByLabel("Bot kaliti").fill("synthetic-invalid");
		await page.getByRole("button", { name: "Botni tekshirish" }).click();
		await expect(page.getByRole("alert")).toContainText(
			"Kalit noto‘g‘ri yoki eskirgan",
		);
		expect(previews()).toBe(1);
		await expect(page.getByLabel("Bot kaliti")).toHaveValue("");
		await page.getByRole("button", { name: "Boshqa usul" }).click();
		await page.getByRole("button", { name: "Keyinroq" }).click();
		await expect(
			page.getByRole("region", { name: "Nimadan boshlaysiz" }),
		).toBeVisible();
		expect(state.skipped).toBe(true);
		await page.reload();
		await expect(
			page.getByRole("heading", { name: "Telegram botni ulash" }),
		).toHaveCount(0);
	});
}

test("managed bot cancellation retains claimed address", async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 820 });
	const { state } = await serve(page, true);
	await page.goto(origin);
	await page.getByRole("button", { name: "Manzilni saqlash" }).click();
	await page.getByRole("button", { name: /Yangi bot yaratish/ }).click();
	await page
		.getByRole("button", { name: "Telegram’da yaratishni boshlash" })
		.click();
	await page.getByRole("button", { name: "So‘rovni bekor qilish" }).click();
	await expect(
		page.getByRole("button", { name: "Telegram’da yaratishni boshlash" }),
	).toBeVisible();
	await page.getByRole("button", { name: "Boshqa usul" }).click();
	await page.getByRole("button", { name: "Orqaga" }).click();
	await expect(
		page.getByText("https://atlas-market.example.org"),
	).toBeVisible();
	await expect(page.getByText(/Hozircha mijozlarga ulashmang/)).toBeVisible();
	await expect(page.getByRole("link", { name: "Havolani sinash" })).toHaveCount(
		0,
	);
	expect(state.address_set).toBe(true);
});

test("Russian address and Telegram steps stay simple", async ({
	page,
}, info) => {
	await page.setViewportSize({ width: 390, height: 820 });
	await page.addInitScript(() => localStorage.setItem("tezroq:lang", "ru"));
	await serve(page, true);
	await page.goto(origin);
	await expect(
		page.getByRole("heading", { name: "Адрес магазина" }),
	).toBeVisible();
	await expect(
		page.getByRole("textbox", { name: "Адрес магазина" }),
	).toHaveValue("atlas-market");
	await page.getByRole("button", { name: "Сохранить адрес" }).click();
	await expect(
		page.getByRole("heading", { name: "Подключить Telegram-бота" }),
	).toBeVisible();
	await page.screenshot({
		path: info.outputPath("telegram-ru-390.png"),
		fullPage: true,
	});
	await expect(
		page.getByRole("button", { name: /Создать нового бота/ }),
	).toBeVisible();
	await expect(
		page.getByRole("button", { name: /Подключить существующего бота/ }),
	).toBeVisible();
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
		390,
	);
});
