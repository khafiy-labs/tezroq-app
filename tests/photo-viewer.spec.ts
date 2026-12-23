import { expect, test } from "@playwright/test";
import { mockTelegram, type Probe } from "./telegram-mock";

const origin = "https://viewer.test";
const id = "11111111-2222-3333-4444-555555555555";
const photo = (color: string, width: number, height: number) =>
	`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="${color}"/></svg>`;
const photos: Record<string, string> = {
	"/photos/tall": photo("teal", 600, 900),
	"/photos/wide": photo("tomato", 900, 600),
};

test("the product page shows whole photos and opens them with zoom", async ({
	page,
}, info) => {
	const product = {
		id,
		name: "Atlas",
		image_url: "/photos/tall",
		image_urls: Object.keys(photos),
		price: { amount_minor: "100", currency: "UZS" },
		variants: [],
	};
	await page.setViewportSize({ width: 390, height: 844 });
	await page.route("**/*", (route) => {
		const { pathname } = new URL(route.request().url());
		if (photos[pathname])
			return route.fulfill({
				contentType: "image/svg+xml",
				body: photos[pathname],
			});
		if (pathname.includes("/products/"))
			return route.fulfill({ json: product });
		if (pathname.endsWith("/products"))
			return route.fulfill({ json: { items: [product] } });
		if (pathname.startsWith("/api/"))
			return route.fulfill({ json: { name: "Atlas", open: true } });
		return route.fulfill({
			path: `apps/storefront/dist${pathname.startsWith("/assets/") ? pathname : "/index.html"}`,
		});
	});
	await page.addInitScript(mockTelegram, { scheme: "light" });
	await page.goto(`${origin}/?startapp=atlas`);
	const shape = (box: { width: number; height: number } | null) =>
		box ? box.width / box.height : 0;
	const card = page.getByRole("link", { name: /Atlas/ });
	expect(shape(await card.locator("img").boundingBox())).toBeCloseTo(0.8, 1);
	await card.click();

	// The frame keeps the shape of the card, and the photo is not cut.
	const image = page.getByRole("img", { name: "Atlas" }).first();
	await expect(image).toHaveCSS("object-fit", "contain");
	expect(shape(await image.boundingBox())).toBeCloseTo(0.8, 1);
	await page.screenshot({ path: info.outputPath("detail.png") });

	await page.getByRole("button", { name: "Rasmni ochish 1 / 2" }).click();
	const viewer = page.getByRole("dialog", { name: "Atlas" });
	const full = viewer.locator("img");
	await expect(full).toHaveAttribute("src", "/photos/tall");
	const before = await full.boundingBox();
	await viewer.getByRole("button", { name: "Kattalashtirish" }).click();
	await expect
		.poll(async () => (await full.boundingBox())?.width ?? 0)
		.toBeGreaterThan((before?.width ?? 0) * 1.9);
	await page.screenshot({ path: info.outputPath("zoom.png") });
	await viewer.getByRole("button", { name: "Keyingi rasm" }).click();
	await expect(full).toHaveAttribute("src", "/photos/wide");
	await expect(viewer.getByText("2 / 2")).toBeVisible();
	await expect(
		viewer.getByRole("button", { name: "Kichraytirish" }),
	).toBeDisabled();

	// The back button of Telegram closes only the photo.
	const back = () =>
		page.evaluate(() =>
			(window as unknown as { __tg: Probe }).__tg.click("BackButton"),
		);
	await back();
	await expect(viewer).toHaveCount(0);
	await expect(page.getByRole("heading", { name: "Atlas" })).toBeVisible();
	await expect(image).toBeVisible();
	await back();
	await expect(card).toBeVisible();
});
