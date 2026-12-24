import { expect, type Page, type Route, test } from "@playwright/test";

const origin = "https://platform.test";
const id = "11111111-1111-4111-8111-111111111111";
const row = {
	store_id: id,
	name: "Atlas",
	slug: "atlas",
	owner: "owner@example.org",
	currency: "UZS",
	created_at: "2026-01-02T00:00:00Z",
	suspended_at: null,
	suspended_reason: null,
	product_limit: null,
	monthly_product_limit: null,
	products: 3,
	last_order_at: null,
	sales_minor: "12500000",
	orders: 2,
};
const detail = {
	...row,
	created_products: 4,
	created_products_month: 1,
	until: "2026-03-10",
	owners: [{ email: "owner@example.org", name: "" }],
	days: [
		{ day: "2026-03-09", currency: "UZS", sales_minor: "12500000", orders: 2 },
	],
	accesses: [],
};
const overview = {
	refreshed_at: "2026-03-10T08:00:00Z",
	until: "2026-03-10",
	stores: { total: 7, active: 1, new: 1, suspended: 0 },
	totals: [
		{
			currency: "UZS",
			sales_minor: "12500000",
			previous_sales_minor: "10000000",
			receipts_minor: "5000000",
			previous_receipts_minor: "0",
			refunds_minor: "0",
			previous_refunds_minor: "0",
			orders: 2,
			previous_orders: 2,
		},
	],
	days: detail.days,
	top: [
		{
			store_id: id,
			name: "Atlas",
			currency: "UZS",
			sales_minor: "12500000",
			orders: 2,
		},
	],
	quiet: [],
};

async function serve(
	page: Page,
	api: (route: Route, path: string) => Promise<void> | undefined,
) {
	await page.route(origin + "/**", (route) => {
		const path = new URL(route.request().url()).pathname;
		const answer = path.startsWith("/api/v1/")
			? api(route, path.slice("/api/v1/".length))
			: undefined;
		if (answer) return answer;
		if (path.startsWith("/api/")) return route.fulfill({ json: {} });
		const [app, file] = path.startsWith("/platform/")
			? ["platform", path.slice("/platform".length)]
			: ["admin", path];
		return route.fulfill({
			path: `apps/${app}/dist${file.startsWith("/assets/") ? file : "/index.html"}`,
		});
	});
}
async function fits(page: Page, width: number) {
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
		width,
	);
}

for (const width of [360, 1440]) {
	test(`dashboard, search, limits and suspension ${width}`, async ({
		page,
	}) => {
		await page.setViewportSize({ width, height: 800 });
		const writes: unknown[] = [];
		let state: Record<string, unknown> = detail;
		await serve(page, (route, path) => {
			const request = route.request();
			if (path === "platform/overview")
				return route.fulfill({ json: overview });
			if (path === "platform/stores") {
				const q = new URL(request.url()).searchParams.get("q");
				return route.fulfill({
					json: { items: q === "none" ? [] : [row], next_cursor: null },
				});
			}
			if (path === `platform/stores/${id}/limits`) {
				writes.push(request.postDataJSON());
				state = { ...state, ...request.postDataJSON() };
			}
			if (path === `platform/stores/${id}/suspend`) {
				writes.push(request.postDataJSON());
				state = {
					...state,
					suspended_at: "2026-03-10T08:00:00Z",
					suspended_reason: request.postDataJSON().reason,
				};
			}
			if (path.startsWith(`platform/stores/${id}`))
				return route.fulfill({ json: state });
		});
		await page.goto(origin + "/platform/");
		await expect(page.getByText("▲ +25%")).toBeVisible();
		const day = page.getByRole("button", { name: /^09\.03: 125.000/ });
		await day.hover();
		await expect(page.getByText("09.03 · 2 ta buyurtma")).toBeVisible();
		await fits(page, width);

		if (width < 1024) {
			await page.getByRole("button", { name: "Menyuni ochish" }).click();
			await expect(page.getByRole("dialog")).toBeVisible();
		}
		await page.getByRole("link", { name: "Do‘konlar" }).click();
		if (width < 1024) await expect(page.getByRole("dialog")).toBeHidden();
		const search = page.getByRole("searchbox");
		await search.fill("none");
		await expect(page.getByText("Do‘kon topilmadi")).toBeVisible();
		await search.fill("");
		await fits(page, width);
		await page.getByRole("link", { name: "Atlas" }).click();

		await expect(page.getByRole("heading", { name: "Atlas" })).toBeVisible();
		await fits(page, width);
		await page.getByLabel("Jami").fill("x");
		await expect(page.getByRole("button", { name: "Saqlash" })).toBeDisabled();
		await page.getByLabel("Jami").fill("50");
		await page.getByRole("button", { name: "Saqlash" }).click();
		await expect(page.getByText("Yaratilgan: 4 / 50")).toBeVisible();

		await page.getByRole("button", { name: "To‘xtatish" }).click();
		const dialog = page.getByRole("alertdialog");
		const confirm = dialog.getByRole("button", { name: "To‘xtatish" });
		await expect(confirm).toBeDisabled();
		await dialog.getByRole("textbox").fill("Tarif to‘lanmagan");
		await confirm.click();
		await expect(dialog).toBeHidden();
		await expect(page.getByText("Tarif to‘lanmagan")).toBeVisible();
		expect(writes).toEqual([
			{ product_limit: 50, monthly_product_limit: null },
			{ reason: "Tarif to‘lanmagan" },
		]);
	});

	test(`enter and leave a store ${width}`, async ({ page }) => {
		await page.setViewportSize({ width, height: 800 });
		let open = false;
		await serve(page, (route, path) => {
			if (path === "platform/overview")
				return route.fulfill({ json: overview });
			if (path === `platform/stores/${id}/access`) {
				open = true;
				return route.fulfill({ json: { store_id: id, admin_path: "/" } });
			}
			if (path === "platform/access") {
				open = false;
				return route.fulfill({ json: { status: "closed" } });
			}
			if (path === `platform/stores/${id}`)
				return route.fulfill({ json: detail });
			if (path === "stores")
				return route.fulfill({
					json: {
						platform_path: "/platform/",
						stores: open
							? [
									{
										store_id: id,
										organization_id: "org",
										name: "Atlas",
										active: true,
										role: "owner",
										permissions: [],
										support_until: new Date(
											Date.now() + 41.5 * 60_000,
										).toISOString(),
										suspended_reason: "Tarif to‘lanmagan",
									},
								]
							: [],
					},
				});
			if (path.endsWith("/dashboard"))
				return route.fulfill({
					json: {
						items: [],
						orders: true,
						finance: false,
						stock: false,
						actions: {},
					},
				});
		});
		await page.goto(`${origin}/platform/stores/${id}`);
		await page.getByRole("button", { name: "Adminkaga kirish" }).click();
		const bar = page.getByRole("region", { name: "Superadmin kirishi" });
		await expect(bar).toContainText("Atlas");
		await expect(bar).toContainText("42 daqiqa");
		await expect(page.getByText("Tarif to‘lanmagan")).toBeVisible();
		await fits(page, width);
		await bar.getByRole("button", { name: "Chiqish" }).click();
		await expect(page).toHaveURL(origin + "/platform/");
		expect(open).toBe(false);
	});
}

test("a seller who is not a platform admin sees no panel", async ({ page }) => {
	await serve(page, (route, path) =>
		path.startsWith("platform/")
			? route.fulfill({ status: 404, json: { error: { code: "NOT_FOUND" } } })
			: undefined,
	);
	await page.goto(origin + "/platform/");
	await expect(page.getByText("Sahifa topilmadi")).toBeVisible();
	await expect(page.getByRole("navigation", { name: "Bo‘limlar" })).toHaveCount(
		0,
	);
});

test("without a session the panel opens the seller login", async ({ page }) => {
	await serve(page, (route) =>
		route.fulfill({ status: 401, json: { error: { code: "UNAUTHORIZED" } } }),
	);
	await page.goto(origin + "/platform/");
	await expect(page).toHaveURL(origin + "/sign-in");
});

test("dashboard sidebar preferences and keyboard navigation survive reload", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1440, height: 800 });
	await serve(page, (route, path) => {
		if (path === "platform/overview") return route.fulfill({ json: overview });
		if (path === "platform/stores")
			return route.fulfill({ json: { items: [row], next_cursor: null } });
	});
	await page.goto(`${origin}/platform/`);
	await expect(page.getByRole("link", { name: "Umumiy" })).toHaveAttribute(
		"aria-current",
		"page",
	);
	await page.getByRole("button", { name: "Menyuni ixchamlashtirish" }).click();
	await expect(
		page.getByRole("button", { name: "Menyuni kengaytirish" }),
	).toBeVisible();
	await page.getByRole("link", { name: "Do‘konlar" }).click();
	await expect(page.getByRole("link", { name: "Do‘konlar" })).toHaveAttribute(
		"aria-current",
		"page",
	);
	await page.getByRole("button", { name: "Tungi rejim" }).click();
	await page.getByRole("button", { name: "Русский" }).click();
	await page.reload();
	await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
	await expect(page.locator("html")).toHaveAttribute("lang", "ru");
	await expect(
		page.getByRole("button", { name: "Развернуть меню" }),
	).toBeVisible();
	await page.getByRole("button", { name: "O‘zbekcha" }).click();
	await page.setViewportSize({ width: 390, height: 844 });
	const menu = page.getByRole("button", { name: "Menyuni ochish" });
	await menu.click();
	await expect(page.getByRole("dialog")).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(page.getByRole("dialog")).toBeHidden();
	await expect(menu).toBeFocused();
	await menu.click();
	await page.setViewportSize({ width: 1440, height: 800 });
	await expect(page.getByRole("dialog")).toBeHidden();
	await fits(page, 1440);
});

for (const width of [360, 1440]) {
	test("standalone unknown platform route " + width, async ({ page }) => {
		await page.setViewportSize({ width, height: 800 });
		await page.addInitScript(() => {
			localStorage.setItem("tezroq:lang", "ru");
			localStorage.setItem("tezroq:theme", "dark");
		});
		const apiCalls: string[] = [];
		await serve(page, (route, path) => {
			apiCalls.push(path);
			if (path.startsWith("platform/overview"))
				return route.fulfill({ json: overview });
		});
		await page.goto(origin + "/platform/unknown?private=do-not-display");
		await expect(
			page.getByRole("heading", { name: "Страница не найдена" }),
		).toBeVisible();
		await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
		await expect(page.locator("header, aside, footer, nav")).toHaveCount(0);
		await expect(page.getByText("do-not-display")).toHaveCount(0);
		await fits(page, width);
		expect(apiCalls).toEqual([]);
		await page.getByRole("button", { name: "На главную" }).click();
		await expect(page).toHaveURL(origin + "/platform/");
	});
}
