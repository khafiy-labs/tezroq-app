import { expect, type Page, test } from "@playwright/test";
const origin = "https://admin.test";
const permissions = [
	"order.read",
	"finance.read",
	"report.read",
	"inventory.read",
	"customer.read",
	"staff.manage",
	"store.settings_update",
];
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function serve(
	page: Page,
	names = ["Atlas", "Baraka"],
	time = () => 250,
) {
	let active = "a";
	await page.route(origin + "/**", async (route) => {
		const { pathname } = new URL(route.request().url());
		if (!pathname.startsWith("/api/"))
			return route.fulfill({
				path:
					"apps/admin/dist" +
					(pathname.startsWith("/assets/") ? pathname : "/index.html"),
			});
		const path = pathname.replace("/api/v1/", "");
		await wait(time());
		if (path === "session/store") {
			active = route.request().postDataJSON().store_id;
			return route.fulfill({ json: {} });
		}
		if (path === "stores")
			return route.fulfill({
				json: {
					stores: names.map((name, i) => ({
						store_id: "ab"[i],
						organization_id: "org",
						name,
						role: "owner",
						active: "ab"[i] === active,
						permissions,
					})),
				},
			});
		const rows = Array.from({ length: 6 }, (_, i) => ({
			order_id: `${path.split("/")[1]}-order-${i}`,
			user_id: String(i),
			display_name: "Mijoz",
			role: "seller",
			status: "paid",
			currency: "UZS",
			total_minor: "24500000",
		}));
		return route.fulfill({
			json: {
				items: path.endsWith("/dashboard") ? [] : rows,
				orders: path.endsWith("/dashboard") ? true : rows,
				members: rows,
				staff: rows,
				customers: rows,
				invitations: [],
				branches: [],
				capabilities: {},
				finance: true,
				stock: true,
				actions: {},
				currency: "UZS",
			},
		});
	});
}
const loader = (page: Page) => page.locator("[data-loader]");
/** The place of each part of the page. */
const places = (page: Page) =>
	page.evaluate(() =>
		[...document.querySelectorAll("header *, nav *, main, main *")].map(
			(el) => {
				const { x, y, width, height } = el.getBoundingClientRect();
				return [el.tagName, x, y, width, height].join(" ");
			},
		),
	);

for (const width of [390, 1440])
	for (const path of [
		"/",
		"/orders",
		"/products",
		"/customers",
		"/reports",
		"/staff",
	])
		test(`the loader covers ${path} ${width} until the page is ready`, async ({
			page,
		}) => {
			await serve(page);
			// The swap from the system font to the web font also moves text.
			await page.route("**/*.woff2", (route) => route.abort());
			await page.setViewportSize({ width, height: 900 });
			// Counts how many times the loader closes. A second time is a flash.
			await page.addInitScript(() => {
				Object.assign(window, { closings: 0 });
				document.addEventListener("DOMContentLoaded", () => {
					const loader = document.querySelector<HTMLElement>("[data-loader]");
					if (loader)
						new MutationObserver(() => {
							if (loader.hidden)
								(window as unknown as { closings: number }).closings++;
						}).observe(loader, { attributeFilter: ["hidden"] });
				});
			});
			await page.goto(origin + path);
			await expect(loader(page)).toBeVisible();
			expect(
				await page.evaluate(
					([x, y]) =>
						[
							[20, 20],
							[x / 2, y / 2],
							[x - 20, y - 20],
						].every(([a, b]) =>
							document.elementFromPoint(a, b)?.closest("[data-loader]"),
						),
					[width, 900],
				),
			).toBe(true);
			await expect(loader(page)).toBeHidden();
			const ready = await places(page);
			await wait(300);
			expect(await places(page)).toEqual(ready);
			expect(
				await page.evaluate(
					() => (window as unknown as { closings: number }).closings,
				),
			).toBe(1);
			expect(
				await page.evaluate(() => document.documentElement.scrollWidth),
			).toBe(width);
		});

test("a store switch shows the loader, a new page does not", async ({
	page,
}) => {
	await serve(page, undefined, () => 500);
	await page.goto(origin + "/orders");
	await expect(loader(page)).toBeHidden();
	await page.getByRole("banner").getByLabel("Do‘kon").selectOption("b");
	await expect(loader(page)).toBeVisible();
	await expect(page.getByTitle("b-order-0")).toBeVisible();
	await expect(loader(page)).toBeHidden();
	await page.getByRole("link", { name: "Mijozlar" }).first().click();
	await expect(page.locator("[data-page-loader]")).toBeVisible();
	await wait(400);
	await expect(loader(page)).toBeHidden();
	await expect(page.locator("[data-page-loader]")).toHaveCount(0);
	await expect(page.locator("tbody tr")).toHaveCount(6);
	await expect(loader(page)).toBeHidden();
});

test("a refresh keeps the rows", async ({ page }) => {
	await serve(page);
	await page.goto(origin + "/orders");
	await expect(page.locator("tbody tr")).toHaveCount(6);
	await expect(loader(page)).toBeHidden();
	const answer = page.waitForResponse("**/orders");
	await page.getByRole("button", { name: "Yangilash" }).click();
	await expect(page.locator("tbody tr")).toHaveCount(6);
	await expect(loader(page)).toBeHidden();
	await answer;
	await expect(page.locator("tbody tr")).toHaveCount(6);
});

test("the header switches the store on a list page", async ({ page }) => {
	await serve(page);
	await page.goto(origin + "/orders");
	await expect(page.locator("tbody")).toContainText("#-order-0");
	const main = page.getByRole("main");
	await expect(main).not.toContainText("Atlas");
	const link = main.getByTitle("a-order-0");
	await expect(link).toBeVisible();
	await page.getByRole("banner").getByLabel("Do‘kon").selectOption("b");
	await expect(link).toHaveCount(0);
	await expect(main.getByTitle("b-order-0")).toBeVisible();
	await expect(main).not.toContainText("Baraka");
});

test("one store shows its name without a selector", async ({ page }) => {
	await serve(page, ["Sinov do‘koni"]);
	await page.goto(origin + "/orders");
	await expect(page.getByRole("banner")).toContainText("Sinov do‘koni");
	await expect(page.locator("#active-store")).toHaveCount(0);
});

test("a failed switch keeps the store", async ({ page }) => {
	await serve(page);
	await page.route("**/session/store", (r) => r.fulfill({ status: 403 }));
	await page.goto(origin + "/orders");
	const select = page.getByRole("banner").getByLabel("Do‘kon");
	await select.selectOption("b");
	await expect(page.getByRole("alert")).toContainText("Ruxsat yo‘q");
	await expect(select).toHaveValue("a");
	await expect(page.getByRole("main").getByTitle("a-order-0")).toBeVisible();
});

test.describe("with motion", () => {
	test.use({ contextOptions: { reducedMotion: "no-preference" } });
	test("the loader closes after the mark is complete", async ({ page }) => {
		let time = 0;
		await serve(page, undefined, () => time);
		// Keeps the time of the animation at the moment when the loader starts to close.
		await page.addInitScript(() => {
			const times: number[] = [];
			Object.assign(window, { times });
			new MutationObserver(() => {
				const mark = document.querySelector("[data-closing] .splash-mark");
				if (mark) times.push(Number(mark.getAnimations()[0].currentTime));
			}).observe(document, {
				subtree: true,
				attributeFilter: ["data-closing"],
			});
		});
		const times = () =>
			page.evaluate(() => (window as unknown as { times: number[] }).times);
		await page.goto(origin + "/orders");
		await expect(page.locator("tbody tr")).toHaveCount(6);
		await expect(loader(page)).toBeVisible();
		expect(await times()).toEqual([]);
		await expect(loader(page)).toBeHidden();
		expect(await times()).toHaveLength(1);
		time = 500;
		await page.getByRole("banner").getByLabel("Do‘kon").selectOption("b");
		await expect(loader(page)).toBeVisible();
		await expect(loader(page)).toBeHidden();
		const closed = await times();
		expect(closed).toHaveLength(2);
		for (const at of closed) expect(at).toBeGreaterThanOrEqual(1440);
	});
});
