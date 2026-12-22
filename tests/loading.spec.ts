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

async function serve(page: Page, names = ["Atlas", "Baraka"]) {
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
		await wait(250);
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
/** Records every move of the page parts from the first paint. */
async function watch(page: Page) {
	// The swap from the system font to the web font also moves text. Without the
	// web font, each recorded move comes from the loading of data.
	await page.route("**/*.woff2", (route) => route.abort());
	await page.addInitScript(() => {
		const moves: string[] = [];
		Object.assign(window, { moves });
		new PerformanceObserver((list) => {
			for (const entry of list.getEntries() as unknown as {
				value: number;
				sources: { node?: Element }[];
			}[])
				moves.push(
					`${entry.value} ${entry.sources
						.map((s) => s.node?.nodeName + "." + s.node?.className)
						.join(" | ")}`,
				);
		}).observe({ type: "layout-shift", buffered: true });
	});
}
const moves = (page: Page) =>
	page.evaluate(() => (window as unknown as { moves: string[] }).moves);

for (const width of [390, 1440])
	for (const path of ["/", "/orders", "/customers", "/reports", "/staff"])
		test(`loading keeps the layout ${path} ${width}`, async ({ page }) => {
			await serve(page);
			await watch(page);
			await page.setViewportSize({ width, height: 900 });
			await page.goto(origin + path);
			await expect(page.getByText("Yuklanmoqda…").first()).toBeAttached();
			if (path === "/orders")
				await expect
					.poll(() =>
						page
							.locator("tbody td span")
							.first()
							.evaluate((el) => el.clientWidth),
					)
					.toBeGreaterThan(100);
			await expect(page.getByText("Yuklanmoqda…")).toHaveCount(0);
			await wait(300);
			expect(await moves(page)).toEqual([]);
			expect(
				await page.evaluate(() => document.documentElement.scrollWidth),
			).toBe(width);
		});

test("a refresh keeps the rows", async ({ page }) => {
	await serve(page);
	await page.goto(origin + "/orders");
	await expect(page.locator("tbody tr")).toHaveCount(6);
	await expect(page.getByText("Yuklanmoqda…")).toHaveCount(0);
	const answer = page.waitForResponse("**/orders");
	await page.getByRole("button", { name: "Yangilash" }).click();
	await expect(page.locator("tbody tr")).toHaveCount(6);
	await expect(page.getByText("Yuklanmoqda…")).toHaveCount(0);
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
