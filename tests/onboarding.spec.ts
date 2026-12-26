import { expect, test } from "@playwright/test";
import { draft, heading, origin, serve } from "./opening-api";
import { overflow } from "./product-api";

// The bot and the address are step 4 of the opening flow.
for (const width of [360, 390, 1440])
	test(`the owner saves the address under the bot ${width}`, async ({
		page,
	}, info) => {
		await page.setViewportSize({ width, height: 820 });
		const state = draft("telegram", { domain: true, managed: true });
		await serve(page, state);
		await page.goto(origin);
		await expect(page).toHaveURL(`${origin}/open/telegram`);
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
	});

test("a deployment without a base domain asks for no address", async ({
	page,
}) => {
	await serve(page, draft("telegram"));
	await page.goto(origin);
	await expect(heading(page)).toHaveText("Telegram va ishga tushirish");
	await expect(
		page.getByRole("textbox", { name: "Do‘kon manzili" }),
	).toHaveCount(0);
});

test("the owner only types a free username, and the bot connects by itself", async ({
	page,
}, info) => {
	await page.setViewportSize({ width: 390, height: 820 });
	const state = draft("telegram", { managed: true });
	await serve(page, state);
	const calls: unknown[] = [];
	let current: Record<string, unknown> | null = null;
	const link = "https://t.me/selgo_agent?start=manage_TEST";
	await page.route("**/bot/managed", (route) => {
		const method = route.request().method();
		if (method === "GET")
			return route.fulfill({ json: { enabled: true, request: current } });
		calls.push(route.request().postDataJSON());
		current =
			method === "DELETE"
				? null
				: {
						id: "r",
						state: "awaiting",
						suggested_username: "atlas_market_bot",
						expires_at: "2027-01-01T00:00:00Z",
					};
		return route.fulfill({
			json: { enabled: true, request: current && { ...current, link } },
		});
	});
	const connected = draft("launch").bot;
	await page.route("**/bot/managed/confirm", (route) => {
		calls.push(route.request().postDataJSON());
		state.bot = connected;
		return route.fulfill({ json: { enabled: true, bot: connected } });
	});
	await page.goto(origin);
	const field = page.getByLabel("Bot foydalanuvchi nomi");
	const create = page.getByRole("button", { name: "Botni yaratish" });
	await expect(page.getByLabel("Bot kaliti")).toHaveCount(0);
	await expect(page.getByText(/BotFather/)).toHaveCount(0);
	await field.fill("atlas");
	await expect(create).toBeDisabled();
	await field.fill("band_bot");
	await expect(
		page.getByText("Bu nom band. Boshqasini tanlang."),
	).toBeVisible();
	await expect(create).toBeDisabled();
	await field.fill("atlas_market_bot");
	await expect(page.getByText("Bu nom bo‘sh")).toBeVisible();
	await page.screenshot({
		path: info.outputPath("username-390.png"),
		fullPage: true,
	});
	await create.click();
	await expect(
		page.getByRole("link", { name: "Telegram’da tasdiqlash" }),
	).toHaveAttribute("href", link);
	expect(await overflow(page)).toBe(0);
	await page.getByRole("button", { name: "So‘rovni bekor qilish" }).click();
	await create.click();
	await expect(
		page.getByRole("link", { name: "Telegram’da tasdiqlash" }),
	).toBeVisible();
	current = {
		...(current as unknown as object),
		state: "candidate",
		candidate_id: "42",
		candidate_username: "atlas_market_bot",
	};
	await expect(
		page.getByRole("button", { name: "Do‘konni ishga tushirish" }),
	).toBeVisible({ timeout: 10000 });
	expect(calls).toEqual([
		{ name: "Atlas", username: "atlas_market_bot" },
		null,
		{ name: "Atlas", username: "atlas_market_bot" },
		{ id: "r", bot_id: "42" },
	]);
});

test("the address and Telegram steps in Russian", async ({ page }, info) => {
	await page.setViewportSize({ width: 390, height: 820 });
	await page.addInitScript(() => localStorage.setItem("tezroq:lang", "ru"));
	const state = draft("telegram", { domain: true, managed: true });
	await serve(page, state);
	await page.route("**/bot/managed", (route) =>
		route.fulfill({ json: { enabled: true, request: null } }),
	);
	await page.goto(origin);
	await expect(
		page.getByRole("textbox", { name: "Адрес магазина" }),
	).toHaveValue("atlas-market");
	await page.getByRole("button", { name: "Сохранить адрес" }).click();
	await expect(page.getByText("Адрес сохранён")).toBeVisible();
	await expect(heading(page)).toHaveText("Telegram и запуск");
	await expect(
		page.getByRole("button", { name: "Создать бота" }),
	).toBeVisible();
	await page.screenshot({
		path: info.outputPath("telegram-ru-390.png"),
		fullPage: true,
	});
	expect(await overflow(page)).toBe(0);
});
