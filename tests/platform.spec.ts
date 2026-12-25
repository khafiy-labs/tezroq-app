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
		await expect(page).toHaveTitle(/Selgo/);
		await expect(page.locator("main h1")).toHaveCSS("font-family", /^Inter,/);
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

const requestID = "22222222-2222-4222-8222-222222222222";
const grantID = "33333333-3333-4333-8333-333333333333";
const versionOf = (version: number, change = {}) => ({
	version,
	price_minor: 14_900_000,
	currency: "UZS",
	limits: { products: 2000, orders: 2000, storage_bytes: 200 * 1024 ** 2 },
	stores: 1,
	revision: null,
	created_at: "2026-03-01T08:00:00Z",
	created_by: "",
	published_at: "2026-03-01T08:00:00Z",
	published_by: "",
	...change,
});
/** The plan API with one open request of the store Atlas. */
function planServer() {
	const calls: { path: string; body: Record<string, unknown>; key?: string }[] =
		[];
	const refuse = (code: string, status = 409) => ({
		status,
		json: { error: { code } },
	});
	const state = {
		allowed: true,
		/** The next grant finds a newer version of the request. */
		stale: false,
		request: {
			id: requestID,
			store_id: id,
			store_name: "Atlas",
			status: "submitted",
			plan_code: "pro",
			plan_version: 1,
			current_plan: "free",
			requester: "owner@example.org",
			contact_kind: "phone",
			contact: "+998901234567" as string | null,
			contact_verified: false,
			note: "<img src=x onerror=alert(1)>",
			reason: null as string | null,
			decided_by: "",
			version: 1,
			created_at: "2026-03-10T08:00:00Z",
			closed_at: null as string | null,
		},
		plan: "free",
		versions: [versionOf(1)],
	};
	const storePlan = (code = state.plan) => ({
		store_id: id,
		at: "2026-03-10T08:00:00Z",
		plan: {
			code,
			version: 1,
			grant_id: code === "free" ? null : grantID,
			starts_at: "2026-03-10T08:00:00Z",
			ends_at: code === "free" ? null : "2026-04-10T18:59:59Z",
			access_until: code === "free" ? null : "2026-04-13T18:59:59Z",
			trial: false,
		},
		usage: [
			{
				metric: "products",
				limit: code === "free" ? 50 : 2000,
				used: 60,
				monthly: false,
				ceiling: 10_000,
			},
			{
				metric: "orders",
				limit: 20,
				used: 25,
				monthly: true,
				ceiling: 20_000,
			},
		],
		grants: [
			{
				id: grantID,
				plan_code: code,
				plan_version: 1,
				starts_at: "2026-03-10T08:00:00Z",
				ends_at: code === "free" ? null : "2099-04-10T18:59:59Z",
				access_until: null,
				trial: false,
				reason: "Shartnoma",
				change_reason: null,
				actor: "root@example.org",
				version: 1,
				created_at: "2026-03-10T08:00:00Z",
			},
		],
		overrides: [],
		requests: [],
		audit: [
			{
				id: "a",
				action: "INSERT",
				resource: "store_plan_grants",
				diff: { plan_code: { before: null, after: "pro" } },
				actor: "root@example.org",
				created_at: "2026-03-10T08:00:00Z",
			},
		],
	});
	const catalog = () => ({
		metrics: [
			{ code: "orders", kind: "limit", monthly: true, ceiling: 20_000 },
			{ code: "products", kind: "limit", monthly: false, ceiling: 10_000 },
			{
				code: "storage_bytes",
				kind: "limit",
				monthly: false,
				ceiling: 100 * 1024 ** 3,
			},
		],
		plans: [
			{
				code: "free",
				name_uz: "Free",
				name_ru: "Free",
				versions: [versionOf(1, { price_minor: 0 })],
			},
			{ code: "pro", name_uz: "Pro", name_ru: "Pro", versions: state.versions },
		],
	});
	const answer = (path: string, method: string, body: Body) => {
		if (path === "platform/overview") return { json: overview };
		if (path === "platform/me")
			return { json: { manages_plans: state.allowed } };
		if (path === `platform/stores/${id}`) return { json: detail };
		if (!state.allowed) return refuse("FORBIDDEN", 403);
		if (path === "platform/plans") return { json: catalog() };
		if (path === "platform/plan-stats")
			return {
				json: {
					plans: [
						{
							code: "free",
							stores: 4,
							trials: 0,
							granted: 0,
							nominal_minor: 0,
						},
						{
							code: "pro",
							stores: 3,
							trials: 1,
							granted: 2,
							nominal_minor: 29_800_000,
						},
					],
					limits: [{ metric: "orders", mode: "shadow", refused: 6 }],
					open_requests: 1,
					support_minutes: 30,
					drift: 0,
				},
			};
		if (path === "platform/plan-requests") {
			const {
				contact: _contact,
				note: _note,
				requester: _requester,
				...item
			} = state.request;
			return {
				json: { items: item.closed_at ? [] : [item], next_cursor: null },
			};
		}
		if (path === `platform/plan-requests/${requestID}`)
			return { json: state.request };
		if (path === `platform/stores/${id}/plan`) return { json: storePlan() };
		if (path.endsWith("/status")) {
			if (body.version !== state.request.version) return refuse("PLAN_STALE");
			state.request = {
				...state.request,
				status: String(body.status),
				reason: (body.reason as string) ?? null,
				version: state.request.version + 1,
				closed_at: body.status === "rejected" ? "2026-03-10T09:00:00Z" : null,
			};
			return { json: storePlan() };
		}
		if (path.endsWith("/plan/grants")) {
			if (state.stale) {
				state.stale = false;
				state.request = { ...state.request, version: 7 };
				return refuse("PLAN_STALE");
			}
			const { version } = body.request as { version: number };
			if (version !== state.request.version) return refuse("PLAN_STALE");
			if (body.confirm) {
				state.plan = "pro";
				state.request = {
					...state.request,
					status: "activated",
					closed_at: "2026-03-10T09:00:00Z",
				};
			}
			return { json: storePlan("pro") };
		}
		if (path.includes("/plan/grants/")) return { json: storePlan("free") };
		if (path === "platform/plans/pro/draft" && method === "PUT") {
			const [last] = state.versions;
			if (body.revision !== last.revision) return refuse("PLAN_STALE");
			const draft = versionOf(2, {
				price_minor: body.price_minor,
				limits: body.limits,
				stores: 0,
				revision: `r${calls.length}`,
				created_by: "root@example.org",
				published_at: null,
			});
			state.versions = [draft, ...state.versions.filter((v) => v.published_at)];
			return { json: catalog() };
		}
		if (path === "platform/plans/pro/draft/publish") {
			const [draft, ...rest] = state.versions;
			if (body.revision !== draft.revision) return refuse("PLAN_STALE");
			state.versions = [
				{
					...draft,
					revision: null,
					published_at: "2026-03-10T09:00:00Z",
					published_by: "root@example.org",
				},
				...rest,
			];
			return { json: catalog() };
		}
	};
	const api = (route: Route, path: string) => {
		const request = route.request();
		// The panel renews its session at the start. This changes no plan.
		const write = request.method() !== "GET" && path !== "auth/refresh";
		const body = write ? (request.postDataJSON() ?? {}) : {};
		if (write)
			calls.push({
				path,
				body,
				key: request.headers()["idempotency-key"],
			});
		const found = answer(path, request.method(), body);
		return found && route.fulfill(found);
	};
	return { state, calls, api };
}
type Body = Record<string, unknown>;

for (const width of [360, 390, 1440]) {
	test(`plan request from the queue to a grant ${width}`, async ({ page }) => {
		await page.setViewportSize({ width, height: 800 });
		const { state, calls, api } = planServer();
		await serve(page, api);
		await page.goto(origin + "/platform/requests");
		await expect(page.getByRole("link", { name: "Atlas" })).toBeVisible();
		// The queue has no contact and no export.
		await expect(page.getByText("901234567")).toHaveCount(0);
		await fits(page, width);
		await page.getByLabel("Holat").selectOption("contacting");
		await expect(page).toHaveURL(/status=contacting/);
		await page.getByRole("link", { name: "Atlas" }).click();

		await expect(page.getByText("+998901234567")).toBeVisible();
		// The note is text and not markup.
		await expect(page.getByText("<img src=x onerror=alert(1)>")).toBeVisible();
		await fits(page, width);
		await page
			.getByRole("button", { name: "Bog‘lanilmoqda deb belgilash" })
			.dblclick();
		await expect(
			page.getByRole("button", { name: "Bog‘lanilmoqda deb belgilash" }),
		).toHaveCount(0);
		expect(calls).toHaveLength(1);

		await page.getByRole("button", { name: "Tarif berish" }).click();
		const dialog = page.getByRole("alertdialog");
		const preview = dialog.getByRole("button", { name: "Natijani ko‘rish" });
		await expect(preview).toBeDisabled();
		await dialog.getByLabel(/^Sabab/).fill("Shartnoma 12");
		state.stale = true;
		await preview.click();
		await expect(dialog.getByRole("alert")).toContainText("o‘zgardi");
		const result = dialog.getByRole("region", { name: "Natija" });
		// The new version of the request arrives a moment after the refusal.
		await expect(async () => {
			await preview.click({ timeout: 1000 });
			await expect(result).toBeVisible({ timeout: 1000 });
		}).toPass();
		await expect(result).toContainText("Pro v1");
		await expect(result).toContainText("Buyurtmalar, oyiga: 25 / 20");
		// A changed field needs a new preview.
		await dialog.getByLabel(/^Sabab/).fill("Shartnoma 13");
		await expect(result).toHaveCount(0);
		await preview.click();
		await dialog.getByRole("button", { name: "Tarif berish" }).dblclick();
		await expect(dialog).toBeHidden();
		await expect(page.getByText("Tarif berildi")).toBeVisible();
		await expect(page.getByRole("button", { name: "Rad etish" })).toHaveCount(
			0,
		);
		const grants = calls.filter((c) => c.path.endsWith("/plan/grants"));
		const [old, sent] = grants.slice(-2);
		expect(grants[0].body.request).toEqual({ id: requestID, version: 2 });
		expect(old.body).toMatchObject({ reason: "Shartnoma 13", preview: true });
		// The confirmation sends the body and the key of its preview.
		const { preview: _preview, ...content } = old.body;
		expect(sent.body).toEqual({ ...content, confirm: true });
		expect(sent.key).toBe(old.key);
		expect(grants[0].key).not.toBe(sent.key);
		expect(sent.body.request).toEqual({ id: requestID, version: 7 });
		expect(sent.body.ends_at).toMatch(/T23:59:59\+05:00$/);
	});

	test(`a plan draft becomes a new version ${width}`, async ({ page }) => {
		await page.setViewportSize({ width, height: 800 });
		const { calls, api } = planServer();
		await serve(page, api);
		await page.goto(origin + "/platform/plans");
		// The amount of the granted plans must not look like revenue.
		const stats = page.locator("section", {
			has: page.getByRole("heading", { name: "Tariflar holati" }),
		});
		await expect(stats).toContainText(/298.000/);
		await expect(stats).toContainText("Bu tushum emas");
		await expect(stats).toContainText("Buyurtmalar, oyiga · kuzatuv");
		const card = page.locator("section", {
			has: page.getByRole("heading", { name: "Pro", exact: true }),
		});
		await card.getByRole("button", { name: "Yangi qoralama" }).click();
		const orders = card.getByLabel("Buyurtmalar, oyiga");
		const save = card.getByRole("button", { name: "Qoralamani saqlash" });
		for (const wrong of ["", "-1", "1.5", "20001"]) {
			await orders.fill(wrong);
			await expect(save).toBeDisabled();
		}
		await orders.fill("3000");
		await card.getByLabel("Oylik narx, so‘m").fill("199 000");
		await fits(page, width);
		await save.click();
		await expect(card.getByText("v2 · qoralama")).toBeVisible();
		// The version in use does not change with the draft.
		await expect(card.getByText("v1 · amalda")).toBeVisible();

		await card.getByRole("button", { name: "Ko‘rib chiqish va nashr" }).click();
		const dialog = page.getByRole("alertdialog");
		await expect(dialog.getByRole("listitem")).toHaveCount(2);
		await expect(dialog).toContainText(/2.000 → 3.000/);
		await dialog.getByRole("button", { name: "Nashr qilish" }).dblclick();
		await expect(card.getByText("v2 · amalda")).toBeVisible();
		await card.getByText("Eski versiyalar").click();
		await expect(card.getByText(/^v1 · /)).toBeVisible();
		await fits(page, width);
		expect(calls.map(({ path, body }) => [path, body])).toEqual([
			[
				"platform/plans/pro/draft",
				{
					revision: null,
					price_minor: 19_900_000,
					limits: {
						products: 2000,
						orders: 3000,
						storage_bytes: 200 * 1024 ** 2,
					},
				},
			],
			["platform/plans/pro/draft/publish", { revision: "r1", confirm: true }],
		]);
	});

	test(`plan of a store with its history ${width}`, async ({ page }) => {
		await page.setViewportSize({ width, height: 800 });
		const { state, calls, api } = planServer();
		state.plan = "pro";
		await serve(page, api);
		await page.goto(`${origin}/platform/stores/${id}`);
		const card = page.locator("section", {
			has: page.getByRole("heading", { name: "Tarif", exact: true }),
		});
		await expect(card.getByText("25 / 20 · limitdan ko‘p")).toBeVisible();
		await expect(card.getByText("Shartnoma · root@example.org")).toBeVisible();
		await card.getByText("Audit", { exact: true }).click();
		await expect(card.getByText("tarif: pro")).toBeVisible();
		await fits(page, width);
		await card.getByRole("button", { name: "Hozir tugatish" }).click();
		const dialog = page.getByRole("alertdialog");
		await dialog.getByLabel(/^Sabab/).fill("Mijoz so‘radi");
		await dialog.getByRole("button", { name: "Natijani ko‘rish" }).click();
		await expect(dialog.getByRole("region")).toContainText("60 / 50");
		await dialog.getByRole("button", { name: "Hozir tugatish" }).click();
		await expect(dialog).toBeHidden();
		expect(calls.map(({ body }) => body)).toEqual([
			{ version: 1, reason: "Mijoz so‘radi", now: true, preview: true },
			{ version: 1, reason: "Mijoz so‘radi", now: true, confirm: true },
		]);
	});
}

test("a rejected plan request needs a reason", async ({ page }) => {
	const { calls, api } = planServer();
	await serve(page, api);
	await page.goto(`${origin}/platform/requests/${requestID}`);
	await page.getByRole("button", { name: "Rad etish" }).click();
	const dialog = page.getByRole("alertdialog");
	const reject = dialog.getByRole("button", { name: "Rad etish" });
	await expect(reject).toBeDisabled();
	await dialog.getByRole("textbox").fill("Javob yo‘q");
	await reject.click();
	await expect(dialog).toBeHidden();
	await expect(page.getByText("Javob yo‘q")).toBeVisible();
	expect(calls.map(({ body }) => body)).toEqual([
		{ version: 1, status: "rejected", reason: "Javob yo‘q" },
	]);
});

test("an admin without the plan permission sees no plans", async ({ page }) => {
	const { state, api } = planServer();
	state.allowed = false;
	await serve(page, api);
	await page.goto(`${origin}/platform/stores/${id}`);
	await expect(page.getByRole("heading", { name: "Atlas" })).toBeVisible();
	await expect(page.getByRole("link", { name: "Arizalar" })).toHaveCount(0);
	await expect(
		page.getByRole("heading", { name: "Tarif", exact: true }),
	).toHaveCount(0);
	await page.goto(origin + "/platform/requests");
	await expect(page.getByText("Ruxsat yo‘q")).toBeVisible();
	await page.goto(origin + "/platform/plans");
	await expect(page.getByText("Ruxsat yo‘q")).toBeVisible();
});
