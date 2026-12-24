import { expect, type Page, test } from "@playwright/test";
import { pickup, sells } from "./options-mock";
import { back, mockTelegram } from "./telegram-mock";

// The API here follows contracts/openapi. The real API has its own tests in Go.
const origin = "https://bot.test";
const id = "11111111-2222-3333-4444-555555555555";
const bot = "7123456789";
const signed = (hash: string) =>
	new URLSearchParams({
		auth_date: "1",
		user: JSON.stringify({ id: 7001 }),
		hash,
	}).toString();

async function app(page: Page) {
	const state = {
		calls: [] as string[],
		logins: [] as unknown[],
		slug: "atlas",
		/** Status of the bot request. */
		bot: 200 as number | "lost",
	};
	await page.addInitScript(mockTelegram, { scheme: "light" });
	await page.route("**/*", (route) => {
		const request = route.request();
		const url = new URL(request.url());
		if (url.origin !== origin) return route.abort();
		const path = url.pathname;
		if (!path.startsWith("/api/"))
			return route.fulfill({
				path:
					"apps/storefront/dist" +
					(path.startsWith("/assets/") ? path : "/index.html"),
			});
		state.calls.push(path.slice(8));
		if (path === "/api/v1/auth/telegram") {
			state.logins.push(request.postDataJSON());
			return route.fulfill({ status: 204 });
		}
		if (path.startsWith("/api/v1/shop-bots/"))
			return state.bot === "lost"
				? route.abort()
				: route.fulfill({
						status: state.bot,
						json: state.bot === 200 ? { slug: state.slug } : { error: {} },
					});
		const slug = path.split("/")[4];
		const product = { id, name: "Mahsulot " + slug, variants: [] };
		if (path.endsWith("/products/" + id))
			return route.fulfill({
				json: { ...product, description: "Tavsif " + slug },
			});
		if (/\/(products|categories|orders)$/.test(path))
			return route.fulfill({
				json: { items: path.endsWith("/products") ? [product] : [] },
			});
		return route.fulfill({
			json: { name: "Do‘kon " + slug, open: true, ...sells(pickup) },
		});
	});
	return state;
}
/** Telegram signs new data for each launch. A reload keeps the data. */
async function launch(page: Page, path: string, initData = signed("first")) {
	await page.addInitScript((data) => {
		const { Telegram } = window as unknown as {
			Telegram: { WebApp: { initData: string } };
		};
		Telegram.WebApp.initData = data;
	}, initData);
	await page.goto(origin + path);
}
const store = (page: Page, slug: string) =>
	page.getByRole("heading", { name: "Do‘kon " + slug });
const lookups = (calls: string[]) =>
	calls.filter((call) => call.startsWith("shop-bots/"));

test("the bot opens its store and signs the buyer in", async ({ page }) => {
	const errors: string[] = [];
	page.on("pageerror", (e) => errors.push(e.message));
	const state = await app(page);
	await launch(page, "/?bot=" + bot);
	await expect(store(page, "atlas")).toBeVisible();
	expect(state.calls[0]).toBe("shop-bots/" + bot);
	expect(lookups(state.calls)).toHaveLength(1);
	await expect
		.poll(() => state.logins)
		.toEqual([{ initData: signed("first"), bot }]);
	// Links inside the app drop the bot. A reload still opens its store.
	await page.getByRole("link", { name: /Mahsulot atlas/ }).click();
	await expect(page).toHaveURL(`${origin}/?startapp=atlas_${id}`);
	await page.reload();
	await expect(page.getByText("Tavsif atlas")).toBeVisible();
	await back(page);
	await expect(store(page, "atlas")).toBeVisible();
	await page.getByRole("link", { name: "Savatcha" }).click();
	await expect(page.getByText("Savatcha bo‘sh")).toBeVisible();
	await page.reload();
	await page.getByRole("link", { name: "Katalog" }).click();
	await expect(store(page, "atlas")).toBeVisible();
	expect(lookups(state.calls)).toHaveLength(3);
	// The signed data is used once.
	expect(state.logins).toHaveLength(1);
	expect(errors).toEqual([]);
});

test("a plain loader stays until the bot names its store", async ({ page }) => {
	await app(page);
	let answer = () => {};
	const held = new Promise<void>((resolve) => {
		answer = resolve;
	});
	await page.route("**/shop-bots/*", async (route) => {
		await held;
		await route.fallback();
	});
	await launch(page, "/?bot=" + bot);
	await expect(page.locator(".starting")).toBeVisible();
	await expect(page.locator(".splash")).toHaveCount(0);
	answer();
	await expect(store(page, "atlas")).toBeVisible();
	await expect(page.locator(".starting")).toHaveCount(0);
});

for (const start of ["startapp", "tgWebAppStartParam"])
	test("a product link of the bot: " + start, async ({ page }) => {
		const state = await app(page);
		await launch(page, `/?bot=${bot}&${start}=atlas_${id}`);
		await expect(page.getByText("Tavsif atlas")).toBeVisible();
		await launch(page, `/?bot=${bot}&${start}=boshqa_${id}`);
		await expect(store(page, "atlas")).toBeVisible();
		await expect(
			page.getByRole("link", { name: /Mahsulot atlas/ }),
		).toBeVisible();
		await expect(page.getByText("Tavsif")).toHaveCount(0);
		expect(state.calls.filter((call) => call.includes("boshqa"))).toEqual([]);
	});

test("a new launch of the shared bot forgets the store bot", async ({
	page,
}) => {
	const state = await app(page);
	await launch(page, "/?bot=" + bot);
	await expect(store(page, "atlas")).toBeVisible();
	await expect.poll(() => state.logins.length).toBe(1);
	state.calls = [];
	await launch(page, "/?startapp=bahor", signed("second"));
	await expect(store(page, "bahor")).toBeVisible();
	await expect
		.poll(() => state.logins[1])
		.toEqual({ initData: signed("second") });
	await page.reload();
	await expect(store(page, "bahor")).toBeVisible();
	expect(state.calls.filter((call) => /shop-bots|atlas/.test(call))).toEqual(
		[],
	);
	// The store of the bot is not the last store of the shared bot.
	await launch(page, "/", signed("third"));
	await expect(store(page, "bahor")).toBeVisible();
});

test("a bot without a store is explained", async ({ page }) => {
	const state = await app(page);
	state.bot = 404;
	await launch(page, "/?bot=" + bot);
	const alert = page.getByRole("alert");
	await expect(alert).toContainText("Do‘kon topilmadi");
	await expect(alert.getByRole("button")).toHaveCount(0);
	await page.evaluate(() => sessionStorage.setItem("tezroq:lang", "ru"));
	await page.reload();
	await expect(alert).toContainText("Магазин не найден");
	expect(state.calls).toEqual(["shop-bots/" + bot, "shop-bots/" + bot]);
	// The address must not reach a different endpoint.
	state.calls = [];
	await launch(page, "/?bot=../shop/atlas");
	await expect(alert).toContainText("Магазин не найден");
	expect(state.calls).toEqual([]);
});

test("an invalid slug of the API opens nothing", async ({ page }) => {
	const state = await app(page);
	for (const slug of ["../admin", "at--las", `atlas_${id}`]) {
		state.slug = slug;
		state.calls = [];
		await launch(page, "/?bot=" + bot);
		await expect(page.getByRole("alert")).toContainText("Do‘kon topilmadi");
		expect(state.calls).toEqual(["shop-bots/" + bot]);
	}
});

test("a lost connection can be retried", async ({ page }) => {
	const state = await app(page);
	state.bot = "lost";
	await launch(page, "/?bot=" + bot);
	const alert = page.getByRole("alert");
	await expect(alert).toContainText("Internet yo‘q");
	state.bot = 503;
	await page.getByRole("button", { name: "Qayta urinish" }).click();
	await expect(alert).toContainText("Yuklab bo‘lmadi");
	expect(state.logins).toEqual([]);
	state.bot = 200;
	await page.getByRole("button", { name: "Qayta urinish" }).click();
	await expect(store(page, "atlas")).toBeVisible();
	await expect
		.poll(() => state.logins)
		.toEqual([{ initData: signed("first"), bot }]);
});

test("a browser gets no data of the store", async ({ page }) => {
	const state = await app(page);
	await page.addInitScript(() => {
		Object.assign(window, { Telegram: undefined });
	});
	await page.goto(origin + "/?bot=" + bot);
	await expect(
		page.getByRole("heading", { name: "404 · Sahifa topilmadi" }),
	).toBeVisible();
	expect(state.calls).toEqual([]);
});
