import {
	type BrowserContext,
	expect,
	type Locator,
	type Page,
	test,
} from "@playwright/test";
import { delivery, sells } from "./options-mock";
import { back, last, mockTelegram } from "./telegram-mock";

// Emulated phones, not real ones: Telegram itself is a stand-in here.
// The android and ios projects in playwright.config.ts choose the device.
const insets = { android: [24, 16], ios: [59, 34] } as const;
type Platform = keyof typeof insets;
const origin = "https://purchase.test";
const id = "11111111-2222-3333-4444-555555555555";
const product = {
	id,
	name: "Atlas",
	price: { amount_minor: "12500000", currency: "UZS" },
	variants: [
		{ id: "v1", combination: ["size", "M"], price_minor: "12500000" },
		{ id: "v2", combination: ["size", "XL"], price_minor: "12500000" },
	],
};

type Network = { delay: number; down: boolean; stalled: boolean };
async function serve(context: BrowserContext) {
	const network: Network = { delay: 0, down: false, stalled: false };
	await context.route("**/*", async (route) => {
		const url = new URL(route.request().url());
		if (url.origin !== origin)
			return route.fulfill({ contentType: "text/javascript", body: "" });
		if (!url.pathname.startsWith("/api/"))
			return route.fulfill({
				path: `apps/storefront/dist${url.pathname.startsWith("/assets/") ? url.pathname : "/index.html"}`,
			});
		if (network.stalled) return;
		if (network.down) return route.abort("internetdisconnected");
		if (network.delay) await new Promise((r) => setTimeout(r, network.delay));
		// The page may be gone by the time a slow answer is ready.
		await route
			.fulfill({
				json: url.pathname.endsWith(id) ? product : { items: [product] },
			})
			.catch(() => {});
	});
	return network;
}
const button = (page: Page, name: string | RegExp) =>
	page.getByRole("button", { name });
/** Two taps on one spot, 80 ms apart, whatever is under the finger by then. */
async function doubleTap(page: Page, target: Locator) {
	await target.click({ trial: true });
	const box = await target.boundingBox();
	if (!box) throw new Error("nothing to tap");
	const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
	await page.touchscreen.tap(x, y);
	await page.waitForTimeout(80);
	await page.touchscreen.tap(x, y);
}
async function addToCart(page: Page) {
	await page.goto(`${origin}/?tgWebAppStartParam=atlas_${id}`);
	await page.getByText("XL").click();
	await button(page, "Savatchaga qo‘shish").click();
	await button(page, "Savatchani ochish").click();
	await expect(page).toHaveURL(`${origin}/cart`);
}
async function contact(page: Page) {
	await page.getByLabel("Ismingiz").fill("Test");
	await page.getByLabel("Telefon").fill("+998 90 123 45 67");
}

let network: Network;
test.beforeEach(async ({ context }) => {
	const platform = test.info().project.name as Platform;
	network = await serve(context);
	await context.addInitScript(mockTelegram, {
		platform,
		safe: [...insets[platform]],
	});
});

test("catalogue to history, then back step by step", async ({ page }) => {
	const errors: string[] = [];
	page.on("pageerror", (e) => errors.push(e.message));
	await page.goto(`${origin}/?tgWebAppStartParam=atlas`);
	await page.getByRole("link", { name: /Atlas/ }).click();
	await page.getByText("XL").click();
	await button(page, "Savatchaga qo‘shish").click();
	await button(page, "Savatchani ochish").click();
	await button(page, "Rasmiylashtirish").click();
	await contact(page);
	await button(page, "Yetkazish").click();
	await page.getByLabel("Yetkazish manzili").fill("Test manzil");
	await button(page, /Davom etish/).click();
	await expect(page).toHaveURL(`${origin}/confirm`);

	await back(page);
	await expect(page).toHaveURL(`${origin}/checkout`);
	await expect(page.getByLabel("Yetkazish manzili")).toHaveValue("Test manzil");
	await back(page);
	await expect(page).toHaveURL(`${origin}/cart`);
	await button(page, "Rasmiylashtirish").click();
	await button(page, /Davom etish/).click();
	await button(page, "Qoralamani saqlash").click();
	await expect(page.getByRole("heading", { name: "Qoralama" })).toBeVisible();
	await back(page);
	await expect(page).toHaveURL(`${origin}/history`);
	await expect(button(page, /Qoralama .*Atlas/)).toHaveCount(1);
	await back(page);
	await expect(page.getByRole("link", { name: /Atlas/ })).toBeVisible();
	await expect.poll(() => last(page, "back.")).toBe("back.hide");
	expect(errors).toEqual([]);
});

test("controls stay inside the safe area", async ({ page }) => {
	const platform = test.info().project.name as Platform;
	const safe = insets[platform];
	await addToCart(page);
	const size = page.viewportSize();
	if (!size) throw new Error("no viewport");
	const inside = async (target: Locator) => {
		const box = await target.boundingBox();
		if (!box) throw new Error("not visible");
		expect(box.y).toBeGreaterThanOrEqual(safe[0]);
		expect(box.y + box.height).toBeLessThanOrEqual(size.height - safe[1]);
		return box;
	};
	const link = await inside(page.getByRole("link", { name: "Savatcha" }));
	const next = await inside(button(page, "Rasmiylashtirish"));
	expect(next.y + next.height).toBeLessThanOrEqual(link.y);
	// Telegram shows its own back button and title.
	await expect(page.getByText("Do‘konga")).toHaveCount(0);
	await expect(page.getByRole("img", { name: "Tijoratchi" })).toHaveCount(0);
	await inside(page.getByText("1 / 3").filter({ visible: true }));
	// The last line of the page can be scrolled clear of the fixed bar.
	await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
	const note = await page.getByText(/^Telegram akkauntingiz/).boundingBox();
	expect((note?.y ?? 0) + (note?.height ?? 0)).toBeLessThanOrEqual(next.y);
	await page.screenshot({
		path: test.info().outputPath(`cart-${platform}.png`),
	});
});

test("closing and reopening keeps the cart but no contact", async ({
	page,
	context,
}) => {
	await addToCart(page);
	await button(page, "Rasmiylashtirish").click();
	await contact(page);
	await page.close();

	const reopened = await context.newPage();
	await reopened.goto(`${origin}/?tgWebAppStartParam=atlas`);
	const cart = reopened.getByRole("link", { name: "Savatcha" });
	await expect(cart).toHaveAccessibleName(/ta mahsulot/);
	await cart.click();
	await expect(reopened.getByText("Atlas")).toBeVisible();
	await button(reopened, "Rasmiylashtirish").click();
	await expect(reopened.getByLabel("Telefon")).toHaveValue("");
	expect(
		await reopened.evaluate(() => JSON.stringify({ ...localStorage })),
	).not.toMatch(/998|Test/);

	const other = await context.newPage();
	await other.goto(`${origin}/cart?tgWebAppStartParam=boshqa`);
	await expect(other.getByText("Savatcha bo‘sh")).toBeVisible();
});

test("the cart shows the image again after reopening", async ({
	page,
	context,
}) => {
	const image = (name: string) => `${origin}/api/image/${name}.svg`;
	let current = "first";
	await context.route("**/api/image/*", (route) =>
		route.fulfill({
			contentType: "image/svg+xml",
			body: '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="5"/>',
		}),
	);
	await context.route(`**/products/${id}`, (route) =>
		route.fulfill({ json: { ...product, image_urls: [image(current)] } }),
	);
	const shows = (on: Page, name: string) =>
		expect(on.locator(`main img[src="${image(name)}"]`)).toBeVisible();
	await addToCart(page);
	await shows(page, "first");
	// Signed URLs expire, so the device must not keep them.
	expect(
		await page.evaluate(() =>
			JSON.stringify([{ ...sessionStorage }, { ...localStorage }]),
		),
	).not.toContain("/image/");
	await page.close();

	current = "second";
	const reopened = await context.newPage();
	await reopened.clock.install();
	await reopened.goto(`${origin}/?tgWebAppStartParam=atlas`);
	await reopened.getByRole("link", { name: "Savatcha" }).click();
	await shows(reopened, "second");
	await button(reopened, "Ko‘paytirish").click();
	await shows(reopened, "second");

	// A long visit gets a new URL before the old one expires.
	current = "third";
	await reopened.clock.fastForward(6 * 60_000);
	await button(reopened, "Rasmiylashtirish").click();
	await contact(reopened);
	await button(reopened, /Davom etish/).click();
	await shows(reopened, "third");
	await button(reopened, "Qoralamani saqlash").click();
	await reopened.reload();
	await shows(reopened, "third");
});

test("reloading the catalogue after going back keeps the store", async ({
	page,
}) => {
	await page.goto(`${origin}/?tgWebAppStartParam=atlas`);
	await page.getByRole("link", { name: "Savatcha" }).click();
	await expect(page).toHaveURL(`${origin}/cart`);
	await back(page);
	await expect(page).toHaveURL(`${origin}/`);
	await page.reload();
	await expect(page.getByRole("link", { name: /Atlas/ })).toBeVisible();
});

test("a double tap adds once and never skips a step", async ({ page }) => {
	await page.goto(`${origin}/?tgWebAppStartParam=atlas_${id}`);
	await page.getByText("XL").click();
	await doubleTap(page, button(page, "Savatchaga qo‘shish"));
	await page.waitForTimeout(500);
	await button(page, "Savatchani ochish").click();
	await expect(page).toHaveURL(`${origin}/cart`);
	await expect(page.getByText("1 ta", { exact: true })).toBeVisible();
	await page.waitForTimeout(500);

	await doubleTap(page, button(page, "Rasmiylashtirish"));
	await contact(page);
	await doubleTap(page, button(page, /Davom etish/));
	await page.waitForTimeout(500);
	await expect(page).toHaveURL(`${origin}/confirm`);

	await doubleTap(page, button(page, "Qoralamani saqlash"));
	await page.waitForTimeout(500);
	await expect(page).toHaveURL(`${origin}/status`);
	await back(page);
	await expect(button(page, /Qoralama .*Atlas/)).toHaveCount(1);
});

test("a slow network waits and a lost one can be retried", async ({ page }) => {
	network.delay = 1500;
	await page.goto(`${origin}/?tgWebAppStartParam=atlas`);
	await expect(page.getByText("Yuklanmoqda…")).toBeAttached();
	await expect(page.getByRole("link", { name: /Atlas/ })).toBeVisible();

	network.delay = 0;
	network.down = true;
	await page.reload();
	// The link is fine, so the buyer is not told that it is broken.
	await expect(page.getByRole("alert")).toContainText("Javob kelmadi");
	network.down = false;
	await button(page, "Qayta urinish").click();
	await page.getByRole("link", { name: /Atlas/ }).click();
	await page.getByText("XL").click();
	await button(page, "Savatchaga qo‘shish").click();
	await button(page, "Savatchani ochish").click();
	await button(page, "Rasmiylashtirish").click();
	await contact(page);

	network.delay = 1500;
	await button(page, /Davom etish/).click();
	await expect(button(page, "Narxlar tekshirilmoqda…")).toBeDisabled();
	await expect(button(page, "Qoralamani saqlash")).toBeEnabled();

	network.delay = 0;
	network.down = true;
	await back(page);
	await button(page, /Davom etish/).click();
	await expect(page.getByRole("alert")).toContainText("Javob kelmadi");
	await expect(button(page, "Qoralamani saqlash")).toHaveCount(0);
	network.down = false;
	await button(page, "Qayta urinish").click();
	await expect(button(page, "Qoralamani saqlash")).toBeEnabled();
});

test("a stalled request ends with a retry", async ({ page }) => {
	await page.clock.install();
	network.stalled = true;
	await page.goto(`${origin}/?tgWebAppStartParam=atlas`);
	await expect(page.getByText("Yuklanmoqda…")).toBeAttached();
	await page.clock.runFor(21_000);
	await expect(page.getByRole("alert")).toContainText("Javob kelmadi");
	network.stalled = false;
	await button(page, "Qayta urinish").click();
	await expect(page.getByRole("link", { name: /Atlas/ })).toBeVisible();
});

test("landscape keeps the cart clear of side cutouts", async ({
	page,
	context,
}) => {
	await context.addInitScript(mockTelegram, {
		platform: "ios",
		safe: [0, 21, 59, 59],
	});
	for (const width of [700, 852]) {
		await page.setViewportSize({ width, height: 393 });
		await page.goto(`${origin}/?tgWebAppStartParam=atlas_${id}`);
		await page.getByText("XL").click();
		for (const target of [
			button(page, "Savatchaga qo‘shish"),
			button(page, "Ko‘paytirish"),
			page.getByRole("heading", { name: "Atlas" }),
		]) {
			const box = await target.boundingBox();
			expect(box?.x).toBeGreaterThanOrEqual(59);
			expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(width - 59);
		}
		const bar = await button(page, "Savatchaga qo‘shish").boundingBox();
		expect((bar?.y ?? 0) + (bar?.height ?? 0)).toBeLessThanOrEqual(393 - 21);
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth),
		).toBe(width);
	}
});

for (const ru of [false, true])
	test(`the button names the missing options ${ru ? "ru" : "uz"}`, async ({
		page,
	}) => {
		await page.addInitScript(
			(lang) => sessionStorage.setItem("tezroq:lang", lang),
			ru ? "ru" : "uz-Latn",
		);
		const variant = (id: string, color: string, size: string) => ({
			id,
			combination: ["color", color, "size", size],
			price_minor: "12500000",
		});
		await page.route(new RegExp(`/api/.*${id}$`), (route) =>
			route.fulfill({
				json: {
					...product,
					variants: [variant("v1", "Ko‘k", "M"), variant("v2", "Oq", "XL")],
				},
			}),
		);
		await page.goto(`${origin}/?tgWebAppStartParam=atlas_${id}`);
		await expect(
			button(page, ru ? "Выберите: цвет, размер" : "Tanlang: rang, o‘lcham"),
		).toBeDisabled();
		await page.getByText("Oq", { exact: true }).click();
		await expect(
			button(page, ru ? "Выберите: размер" : "Tanlang: o‘lcham"),
		).toBeDisabled();
		await page.getByText("XL", { exact: true }).click();
		await expect(
			button(page, ru ? "Добавить в корзину" : "Savatchaga qo‘shish"),
		).toBeEnabled();
	});

for (const [inquiries, text] of [
	[false, "Bu hududga yetkazish narxi hali yo‘q. Boshqa usulni tanlang."],
	[
		true,
		"Bu hududga yetkazish narxi hali yo‘q. Boshqa usulni tanlang yoki do‘konga yozing.",
	],
] as const)
	test(`a delivery without a price says what to do, questions ${inquiries ? "open" : "closed"}`, async ({
		page,
	}) => {
		await page.route(`${origin}/api/v1/shop/atlas`, (route) =>
			route.fulfill({
				json: {
					open: true,
					inquiries,
					require_name: true,
					require_phone: true,
					...sells({
						...delivery({}),
						required_fields: ["phone", "address"],
					}),
				},
			}),
		);
		await addToCart(page);
		await button(page, "Rasmiylashtirish").click();
		await contact(page);
		await page.getByLabel("Yetkazish manzili").fill("Test manzil");
		await button(page, /Davom etish/).click();
		await expect(page.getByRole("alert")).toHaveText(text);
	});
