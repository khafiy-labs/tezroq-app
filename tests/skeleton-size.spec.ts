import { expect, type Page, test } from "@playwright/test";
import { mockTelegram } from "./telegram-mock";

const origin = "https://skeleton.test";
const id = "11111111-2222-3333-4444-555555555555";
const price = { amount_minor: "24900000", currency: "UZS" };

/** Place and size of the main parts of the page. */
const boxes = (page: Page, selector: string) =>
	page.locator(selector).evaluateAll((found) =>
		found.slice(0, 4).map((part) => {
			const { x, y, width, height } = part.getBoundingClientRect();
			return [x, y, width, height].map(Math.round);
		}),
	);

for (const layout of ["grid", "list"])
	for (const width of [360, 1440])
		test(`skeletons have the size of the ${layout} at ${width}`, async ({
			page,
		}) => {
			let release = () => {};
			let gate = Promise.resolve();
			const hold = () => {
				gate = new Promise((resolve) => {
					release = resolve;
				});
			};
			await page.setViewportSize({ width, height: 900 });
			await page.route("**/*", async (route) => {
				const { pathname } = new URL(route.request().url());
				if (!pathname.startsWith("/api/"))
					return route.fulfill({
						path: `apps/storefront/dist${pathname.startsWith("/assets/") ? pathname : "/index.html"}`,
					});
				await gate;
				const list = [1, 2, 3, 4, 5].map((n) => ({
					id: n === 1 ? id : String(n),
					name: `Atlas ${n}`,
					price,
				}));
				return route.fulfill({
					json: pathname.endsWith("/categories")
						? {
								items: [
									{ id: "a", name: "Kiyim" },
									{ id: "b", name: "Sumka" },
								],
							}
						: pathname.endsWith("/products")
							? { items: list }
							: pathname.endsWith(id)
								? {
										...list[0],
										variants: [
											{
												id: "v",
												combination: ["size", "XL"],
												price_minor: price.amount_minor,
											},
										],
									}
								: { name: "Atlas", open: true, layout },
				});
			});
			// The first visit tells the shape of the catalogue.
			await page.addInitScript(mockTelegram, { scheme: "light" });
			await page.goto(`${origin}/?startapp=atlas`);
			await expect(page.getByText("Atlas 1")).toBeVisible();
			hold();
			await page.reload();
			await expect(page.getByText("Yuklanmoqda…")).toBeAttached();
			const cards = "main > :last-child > *";
			const parts = "main > :first-child, main > :nth-child(3) > *";
			const before = await boxes(page, cards);
			const beforeParts = await boxes(page, parts);
			release();
			const card = page.getByRole("link", { name: "Atlas 1" });
			await expect(card).toBeVisible();
			await expect(page.getByRole("group").first()).toBeVisible();
			expect(await boxes(page, cards)).toEqual(before);
			// The first part, then three category tiles.
			expect((await boxes(page, parts)).slice(0, 3)).toEqual(
				beforeParts.slice(0, 3),
			);

			hold();
			await card.click();
			await expect(page.getByText("Yuklanmoqda…")).toBeAttached();
			await page.waitForTimeout(400);
			const panel = "main .bg-panel.p-4";
			const [box] = await boxes(page, panel);
			release();
			await expect(page.getByText("XL")).toBeVisible();
			expect((await boxes(page, panel))[0]).toEqual(box);
		});
