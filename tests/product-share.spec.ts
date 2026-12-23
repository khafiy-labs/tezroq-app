import { expect, test } from "@playwright/test";
import { origin, overflow, serve, shirt } from "./product-api";

for (const width of [360, 1440]) {
	test(`published product link can be copied without editing at ${width}`, async ({
		page,
	}) => {
		await page.setViewportSize({ width, height: 800 });
		await page.addInitScript(() => {
			Object.defineProperty(navigator, "clipboard", {
				value: {
					writeText: async (link: string) =>
						sessionStorage.setItem("copied-link", link),
				},
			});
		});
		const server = await serve(page, {
			products: [
				shirt(),
				shirt({ id: "draft", name: "Qoralama", status: "draft" }),
				shirt({ id: "archived", name: "Arxiv", status: "archived" }),
			],
			bot: { username: "atlas_bot", has_main_app: true },
		});
		await page.goto(`${origin}/products`);
		const copy = page.getByRole("button", {
			name: "Mahsulot havolasini nusxalash: Paxta ko‘ylak",
		});
		await expect(copy).toBeVisible();
		await expect(
			page.getByRole("button", { name: /Mahsulot havolasini nusxalash/ }),
		).toHaveCount(1);
		await copy.click();
		await expect
			.poll(() => page.evaluate(() => sessionStorage.getItem("copied-link")))
			.toBe("https://t.me/atlas_bot?startapp=atlas-chilonzor_shirt");
		await expect(copy).toHaveAttribute("title", "Havola nusxalandi");
		expect(server.writes()).toHaveLength(0);
		expect(await overflow(page)).toBe(0);
	});
}

test("clipboard rejection permits manual copy and legacy links", async ({
	page,
}) => {
	await page.addInitScript(() =>
		Object.defineProperty(navigator, "clipboard", {
			value: {
				writeText: async () => {
					throw new Error("denied");
				},
			},
		}),
	);
	const server = await serve(page, { products: [shirt()] });
	await page.goto(`${origin}/products/shirt`);
	await page
		.getByRole("button", { name: /Mahsulot havolasini nusxalash/ })
		.click();
	const dialog = page.getByRole("dialog");
	await expect(dialog).toBeVisible();
	await expect(dialog.getByLabel("Havola")).toHaveValue(
		"https://t.me/demo_bot/shop?startapp=atlas-chilonzor_shirt",
	);
	await page.keyboard.press("Escape");
	await expect(dialog).toBeHidden();
	expect(server.writes()).toHaveLength(0);
});

test("unconfigured store offers no misleading product link", async ({
	page,
}) => {
	await serve(page, { products: [shirt()], link: "" });
	await page.goto(`${origin}/products`);
	await expect(
		page.getByRole("link", { name: "Paxta ko‘ylak", exact: true }),
	).toBeVisible();
	await expect(
		page.getByRole("button", { name: /Mahsulot havolasini nusxalash/ }),
	).toHaveCount(0);
});
