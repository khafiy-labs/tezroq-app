import { expect, test } from "@playwright/test";
import { draft, heading, next, origin, serve } from "./opening-api";
import { overflow } from "./product-api";

// The address is a part of step 1, and the bot is step 4 of the opening flow.
for (const width of [360, 390, 1440])
	test(`the owner saves the address in step 1 ${width}`, async ({
		page,
	}, info) => {
		await page.setViewportSize({ width, height: 820 });
		// An old draft with all answers stopped before the address.
		const state = draft("product", { domain: true });
		await serve(page, state);
		await page.goto(origin);
		await expect(page).toHaveURL(`${origin}/open/store`);
		const field = page.getByRole("textbox", { name: "Do‘kon manzili" });
		await expect(field).toHaveValue("atlas-market");
		await next(page).click();
		await expect(
			page.getByText("Avval do‘kon manzilini saqlang"),
		).toBeVisible();
		await expect(field).toBeFocused();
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
		expect(await overflow(page)).toBe(0);
		await page.screenshot({
			path: info.outputPath(`address-${width}.png`),
			fullPage: true,
		});
		await page.getByRole("button", { name: "Manzilni saqlash" }).click();
		await expect(
			page.getByText("https://atlas-market-2.example.org"),
		).toBeVisible();
		await expect(page.getByText(/Hozircha mijozlarga ulashmang/)).toBeVisible();
		await expect(
			page.getByRole("link", { name: "Havolani sinash" }),
		).toHaveCount(0);
		expect(state.slug).toBe("atlas-market-2");
		await next(page).click();
		await expect(heading(page)).toHaveText("Birinchi mahsulot");
		// The finished questions are not sent again.
		expect(state.saved).toHaveLength(0);
	});

test("a deployment without a base domain asks for no address", async ({
	page,
}) => {
	await serve(page, draft("store"));
	await page.goto(origin);
	await expect(heading(page)).toHaveText("Do‘koningiz haqida");
	await expect(
		page.getByRole("textbox", { name: "Do‘kon manzili" }),
	).toHaveCount(0);
});

test("a refused token does not stay in the form, and a managed request can stop", async ({
	page,
}) => {
	await page.setViewportSize({ width: 390, height: 820 });
	await serve(page, draft("telegram", { managed: true }));
	let candidate: object | null = null;
	await page.route("**/bot/managed", (route) => {
		const method = route.request().method();
		if (method === "POST")
			candidate = {
				id: "r",
				state: "awaiting",
				suggested_username: "atlas_market_bot",
				expires_at: "2027-01-01T00:00:00Z",
			};
		if (method === "DELETE") candidate = null;
		return route.fulfill({ json: { enabled: true, request: candidate } });
	});
	await page.route("**/bot/preview", (route) =>
		route.fulfill({
			status: 422,
			json: { error: { code: "BOT_TOKEN_INVALID" } },
		}),
	);
	await page.goto(origin);
	await expect(page).toHaveURL(`${origin}/open/telegram`);
	const start = page.getByRole("button", {
		name: "Telegram’da yaratishni boshlash",
	});
	await start.click();
	await page.getByRole("button", { name: "So‘rovni bekor qilish" }).click();
	await expect(start).toBeVisible();
	await page.getByRole("button", { name: "Mavjud botni ulash" }).click();
	await page.getByLabel("Bot kaliti").fill("synthetic-invalid");
	await page.getByRole("button", { name: "Botni tekshirish" }).click();
	await expect(page.getByRole("alert")).toContainText(
		"Kalit noto‘g‘ri yoki eskirgan",
	);
	await expect(page.getByLabel("Bot kaliti")).toHaveValue("");
	expect(await overflow(page)).toBe(0);
});

test("the address and Telegram steps in Russian", async ({ page }, info) => {
	await page.setViewportSize({ width: 390, height: 820 });
	await page.addInitScript(() => localStorage.setItem("tezroq:lang", "ru"));
	const state = draft("telegram", { domain: true, managed: true });
	await serve(page, state);
	await page.goto(origin);
	await expect(
		page.getByRole("textbox", { name: "Адрес магазина" }),
	).toHaveValue("atlas-market");
	await page.getByRole("button", { name: "Сохранить адрес" }).click();
	await expect(page.getByText("Адрес сохранён")).toBeVisible();
	await page.goto(origin);
	await expect(heading(page)).toHaveText("Telegram и запуск");
	await expect(
		page.getByRole("button", { name: "Создать нового бота" }),
	).toBeVisible();
	await expect(
		page.getByRole("button", { name: "Подключить существующего" }),
	).toBeVisible();
	await page.screenshot({
		path: info.outputPath("telegram-ru-390.png"),
		fullPage: true,
	});
	expect(await overflow(page)).toBe(0);
});
