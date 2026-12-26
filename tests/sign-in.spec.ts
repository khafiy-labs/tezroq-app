import { expect, type Page, type Route, test } from "@playwright/test";
import { build } from "vite";

const origin = "https://savdo.test";
const outDir = "node_modules/.admin-base";
test.beforeAll(async () => {
	await build({
		root: "apps/admin",
		configFile: "apps/admin/vite.config.mts",
		base: "/admin/",
		logLevel: "warn",
		build: { outDir: `../../${outDir}`, emptyOutDir: true },
	});
});

test("email login opens the admin panel under a base path", async ({
	page,
}) => {
	let signedIn = false;
	let status = 422;
	const emails: unknown[] = [];
	await page.route(`${origin}/**`, (route) => {
		const path = new URL(route.request().url()).pathname;
		if (path === "/api/v1/stores")
			return signedIn
				? route.fulfill({
						json: {
							stores: [
								{
									store_id: "a",
									organization_id: "org",
									name: "Atlas",
									active: true,
								},
							],
						},
					})
				: route.fulfill({ status: 401 });
		if (path === "/api/v1/auth/email/request") {
			emails.push(route.request().postDataJSON());
			return route.fulfill({ status });
		}
		if (path.startsWith("/api/")) return route.fulfill({ status: 403 });
		expect(path).toMatch(/^\/admin(\/|$)/);
		const file = path.startsWith("/admin/assets/")
			? path.slice("/admin".length)
			: "/index.html";
		return route.fulfill({ path: outDir + file });
	});
	await page.goto(`${origin}/admin`);
	await page.getByRole("link", { name: "Kirish" }).click();
	await expect(page).toHaveURL(`${origin}/admin/sign-in`);
	await expect(page.getByRole("navigation")).toHaveCount(0);
	await page.getByLabel("Email").fill("seller@example.org");
	const send = page.getByRole("button", { name: "Havola olish" });
	await send.click();
	await expect(page.getByRole("alert")).toHaveText(/Email manzilini/);
	status = 202;
	await send.click();
	await expect(page.getByRole("status")).toContainText("seller@example.org");
	expect(emails).toEqual([
		{ email: "seller@example.org" },
		{ email: "seller@example.org" },
	]);
	await page.getByRole("button", { name: "Kirdim" }).click();
	await expect(page.getByRole("alert")).toContainText("Hali kirilmagan");
	signedIn = true;
	await page.evaluate(() => window.dispatchEvent(new Event("focus")));
	await expect(page.getByRole("banner")).toContainText("Atlas");

	await page.getByRole("link", { name: "Buyurtmalar" }).first().click();
	await expect(page).toHaveURL(`${origin}/admin/orders`);
	await page.reload();
	await expect(page.getByRole("heading", { level: 1 })).toHaveText(
		"Buyurtmalar",
	);
});

type Reply = { status?: number; json?: unknown };
async function serve(
	page: Page,
	api: (path: string, route: Route) => Reply | undefined,
) {
	const calls: string[] = [];
	await page.route(`${origin}/**`, (route) => {
		const path = new URL(route.request().url()).pathname;
		if (path.startsWith("/api/v1/")) {
			const name = path.slice("/api/v1/".length);
			calls.push(`${route.request().method()} ${name}`);
			// An account without a store has an empty draft of the opening flow.
			const other =
				name === "setup/draft" ? { json: { sections: {} } } : { status: 403 };
			return route.fulfill(api(name, route) ?? other);
		}
		const file = path.startsWith("/admin/assets/")
			? path.slice("/admin".length)
			: "/index.html";
		return route.fulfill({ path: outDir + file });
	});
	return calls;
}
const atlas = {
	store_id: "a",
	organization_id: "org",
	name: "Atlas",
	active: true,
	role: "owner",
	permissions: [
		"order.read",
		"catalog.read",
		"staff.manage",
		"role.manage",
		"store.settings_update",
	],
};
const owned = { json: { stores: [atlas] } };

test("activity renews the session once", async ({ page }) => {
	const calls = await serve(page, (path) => {
		if (path === "stores") return owned;
		if (path === "auth/refresh") return { status: 204 };
		if (path === "stores/a/orders") return { json: { orders: [] } };
	});
	const count = (call: string) => calls.filter((c) => c === call).length;
	await page.goto(`${origin}/admin/orders`);
	await expect.poll(() => count("POST auth/refresh")).toBe(1);
	await page.getByRole("button", { name: "Yangilash" }).click();
	await expect.poll(() => count("GET stores/a/orders")).toBe(2);
	await page.reload();
	await expect.poll(() => count("GET stores/a/orders")).toBe(3);
	await expect(page.getByRole("button", { name: "Yangilash" })).toBeEnabled();
	expect(count("POST auth/refresh")).toBe(1);
});

test("a request that lost the renewal race runs again", async ({ page }) => {
	await page.addInitScript(() =>
		localStorage.setItem("tezroq:renewed", String(Date.now() + 60_000)),
	);
	let first = true;
	await serve(page, (path) => {
		if (path !== "stores") return;
		if (!first) return owned;
		first = false;
		return { status: 401 };
	});
	await page.goto(`${origin}/admin`);
	await expect(page.getByRole("banner")).toContainText("Atlas");
});

test("an expired session opens login on every page", async ({ page }) => {
	let active = true;
	await serve(page, (path) => {
		if (!active) return { status: 401 };
		if (path === "stores") return owned;
		if (path === "stores/a/orders") return { json: { orders: [] } };
	});
	await page.goto(`${origin}/admin/orders`);
	const refresh = page.getByRole("button", { name: "Yangilash" });
	await expect(refresh).toBeEnabled();
	active = false;
	await refresh.click();
	await expect(page.getByLabel("Email")).toBeVisible();
	await expect(page.getByRole("table")).toHaveCount(0);
	for (const path of ["/products", "/design", "/menu"]) {
		await page.goto(`${origin}/admin${path}`);
		await expect(page.getByLabel("Email")).toBeVisible();
	}
});

for (const [width, name, action] of [
	[1440, "Chiqish", "logout"],
	[360, "Barcha qurilmalardan chiqish", "logout-all"],
] as const)
	test(`${action} at ${width}`, async ({ page }) => {
		await page.setViewportSize({ width, height: 800 });
		let status = 503;
		const calls = await serve(page, (path) => {
			if (path === "stores") return owned;
			if (path.startsWith("auth/logout")) return { status };
		});
		await page.goto(`${origin}/admin/menu`);
		await page.getByRole("button", { name: "Hisob" }).first().click();
		const dialog = page.getByRole("dialog");
		const leave = dialog.getByRole("button", { name, exact: true });
		await leave.click();
		await expect(dialog.getByRole("alert")).toBeVisible();
		status = 204;
		await leave.click();
		await expect(page.getByLabel("Email")).toBeVisible();
		expect(calls).toContain(`POST auth/${action}`);
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth),
		).toBe(width);
	});

const providers = (...linked: string[]) => ({
	json: { providers: ["google", "telegram"], linked },
});

for (const width of [390, 1440]) {
	test(`provider buttons stay in place during session and provider discovery at ${width}`, async ({
		page,
	}) => {
		await page.setViewportSize({ width, height: 900 });
		await serve(page, (path) =>
			path === "auth/providers" ? providers() : { status: 401 },
		);
		let releaseSession!: () => void;
		let releaseProviders!: () => void;
		const session = new Promise<void>((resolve) => {
			releaseSession = resolve;
		});
		const discovery = new Promise<void>((resolve) => {
			releaseProviders = resolve;
		});
		await page.route("**/api/v1/stores", async (route) => {
			await session;
			await route.fallback();
		});
		await page.route("**/api/v1/auth/providers", async (route) => {
			await discovery;
			await route.fallback();
		});
		await page.goto(origin + "/admin/sign-in", {
			waitUntil: "domcontentloaded",
		});
		const google = page.getByRole("button", { name: "Google orqali kirish" });
		const telegram = page.getByRole("button", {
			name: "Telegram orqali kirish",
		});
		await expect(google).toBeVisible();
		await expect(telegram).toBeVisible();
		await expect(google).toBeDisabled();
		await expect(telegram).toBeDisabled();
		await page.evaluate(() => document.fonts.ready);
		const layout = () =>
			Promise.all(
				[google, telegram, page.locator('input[type="email"]')].map((el) =>
					el.boundingBox(),
				),
			);
		const before = await layout();
		releaseSession();
		await expect(page.getByLabel("Email")).toBeVisible();
		await expect(google).toBeDisabled();
		releaseProviders();
		await expect(google).toBeEnabled();
		await expect(telegram).toBeEnabled();
		expect(await layout()).toEqual(before);
	});
}
test("only configured providers can be used after discovery", async ({
	page,
}) => {
	await serve(page, (path) =>
		path === "auth/providers"
			? { json: { providers: ["telegram"], linked: [] } }
			: { status: 401 },
	);
	await page.goto(origin + "/admin/sign-in");
	await expect(
		page.getByRole("button", { name: "Telegram orqali kirish" }),
	).toBeEnabled();
	await expect(
		page.getByRole("button", { name: "Google orqali kirish" }),
	).toHaveCount(0);
});

test("Google login returns to the page with its hash", async ({ page }) => {
	const token = "t".repeat(43);
	let active = false;
	let status = 503;
	const bodies: unknown[] = [];
	await serve(page, (path, route) => {
		if (path === "stores")
			return active ? { json: { stores: [] } } : { status: 401 };
		if (path === "auth/providers") return providers();
		if (path === "auth/google/start") {
			bodies.push(route.request().postDataJSON());
			active = status === 200;
			// The provider and the API callback end on this page.
			return { status, json: { url: `${origin}/admin/sign-in` } };
		}
		if (path === "invitations/accept") {
			bodies.push(route.request().postDataJSON());
			return { json: { role: "seller" } };
		}
	});
	await page.goto(`${origin}/admin/invite#${token}`);
	await expect(page).toHaveURL(`${origin}/admin/sign-in`);
	await expect(
		page.getByRole("button", { name: "Telegram orqali kirish" }),
	).toBeVisible();
	await expect(page.getByLabel("Email")).toBeVisible();
	const google = page.getByRole("button", { name: "Google orqali kirish" });
	await google.click();
	await expect(page.getByRole("alert")).toContainText("ochilmadi");
	status = 200;
	await google.click();
	await page.getByRole("button", { name: "Taklifni qabul qilish" }).click();
	await expect.poll(() => bodies.length).toBe(3);
	expect(bodies).toEqual([{ link: false }, { link: false }, { token }]);
});

test("a failed provider login shows its reason", async ({ page }) => {
	let active = false;
	await serve(page, (path) => {
		if (path === "stores") return active ? owned : { status: 401 };
		if (path === "auth/providers") return providers();
	});
	for (const [code, text] of [
		["cancelled", "Kirish to‘xtatildi"],
		["email", "Email havolasi bilan kiring"],
		["<b>x", "Kirib bo‘lmadi"],
	]) {
		await page.goto(
			`${origin}/admin/sign-in?error=${encodeURIComponent(code)}`,
		);
		await expect(page.getByRole("alert")).toContainText(text);
		await expect(page.getByLabel("Email")).toBeVisible();
	}
	// A failed link keeps the session, so the reason stays until the seller leaves.
	active = true;
	await page.goto(`${origin}/admin/sign-in?error=taken`);
	await expect(page.getByRole("alert")).toContainText("boshqa foydalanuvchiga");
	await page
		.getByRole("button", { name: "Boshqaruv paneliga qaytish" })
		.click();
	await expect(page.getByRole("banner")).toContainText("Atlas");
});

test("a seller links Telegram and returns to the same page", async ({
	page,
}) => {
	const linked = ["google"];
	let body: unknown;
	await serve(page, (path, route) => {
		if (path === "stores") return owned;
		if (path === "auth/providers") return providers(...linked);
		if (path === "auth/telegram/start") {
			body = route.request().postDataJSON();
			linked.push("telegram");
			return { json: { url: `${origin}/admin/sign-in` } };
		}
	});
	await page.goto(`${origin}/admin/menu`);
	const open = page.getByRole("button", { name: "Hisob" }).first();
	await open.click();
	const dialog = page.getByRole("dialog");
	await expect(dialog.getByText("Ulangan")).toHaveCount(1);
	await dialog.getByRole("button", { name: "Ulash Telegram" }).click();
	await expect(page).toHaveURL(`${origin}/admin/menu`);
	await open.click();
	await expect(dialog.getByText("Ulangan")).toHaveCount(2);
	expect(body).toEqual({ link: true });
});

for (const [width, theme] of [
	[1440, "light"],
	[360, "dark"],
] as const)
	test(`sign-in page at ${width}`, async ({ page }, info) => {
		await page.setViewportSize({ width, height: 800 });
		await serve(page, (path) =>
			path === "auth/providers" ? providers() : { status: 401 },
		);
		await page.goto(`${origin}/admin/sign-in`);
		if (theme === "dark")
			await page.getByRole("button", { name: "Qorong‘i rejim" }).click();
		await expect(page.getByLabel("Email")).toBeVisible();
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth),
		).toBe(width);
		await page.evaluate(() =>
			Promise.all(document.getAnimations().map((a) => a.finished)),
		);
		await page.screenshot({ path: info.outputPath("sign-in.png") });
	});

const limits = (products: number, staff: number) => ({
	products,
	skus: products * 4,
	orders: 20,
	staff,
	storage_bytes: 209715200,
});
/** The answer of GET /api/v1/plans. The prices are not those of the seed. */
const published = {
	plans: [
		["free", "Free", "Free", 0, limits(50, 0)],
		["start", "Boshlang‘ich", "Начальный", 8100000, limits(500, 2)],
		["pro", "Pro", "Pro", 15200000, limits(2000, 5)],
	].map(([code, name_uz, name_ru, price_minor, limits]) => ({
		code,
		version: 1,
		name_uz,
		name_ru,
		price_minor,
		currency: "UZS",
		limits,
	})),
};

for (const width of [1440, 1024, 768, 390, 360, 320])
	test(`a visitor sees the public page at ${width}`, async ({ page }, info) => {
		const errors: string[] = [];
		page.on("pageerror", (e) => errors.push(e.message));
		await page.setViewportSize({ width, height: 800 });
		await serve(page, (path) =>
			path === "auth/providers"
				? providers()
				: path === "plans"
					? { json: published }
					: { status: 401 },
		);
		const fits = async () =>
			expect(
				await page.evaluate(() => document.documentElement.scrollWidth),
			).toBe(width);
		await page.goto(`${origin}/admin`);
		const title = page.getByRole("heading", { level: 1 });
		await expect(title).toHaveText("Do‘koningiz endi Telegramda");
		await expect(page).toHaveTitle("Selgo: Telegramdagi do‘koningiz");
		// One in the header and one in the footer.
		const logos = page.getByRole("img", { name: "Selgo" });
		await expect(logos).toHaveCount(2);
		const checkLogo = async (pattern: RegExp) => {
			for (const logo of await logos.all()) {
				await expect(logo).toHaveAttribute("src", pattern);
				await expect(logo).toHaveCSS("height", "28px");
				await expect
					.poll(() =>
						logo.evaluate((img: HTMLImageElement) => img.naturalWidth),
					)
					.toBeGreaterThan(0);
			}
		};
		await checkLogo(/selgo-text-(?!white-)/);
		const headerBar = page.locator("header").first().locator("..");
		await expect(headerBar).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
		await page.evaluate(() => window.scrollTo(0, 160));
		await expect(headerBar).not.toHaveCSS(
			"background-color",
			"rgba(0, 0, 0, 0)",
		);
		await page.evaluate(() => window.scrollTo(0, 0));
		await expect(headerBar).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
		await expect(page.locator("[data-loader]")).toBeHidden();
		await page.screenshot({ path: info.outputPath("hero.png") });

		// One order goes from the phone to the panel. The stock follows docs/product.md §9.
		const demo = page.getByRole("region", { name: "Buyurtma namoyishi" });
		const stock = async (onHand: number, reserved: number, free: number) =>
			expect(demo.getByRole("definition")).toContainText([
				String(onHand),
				String(reserved),
				String(free),
			]);
		await stock(5, 0, 5);
		await demo.getByRole("button", { name: "Buyurtma berish" }).click();
		await stock(5, 1, 4);
		await expect(
			demo.getByRole("button", { name: "Buyurtmani tasdiqlash" }),
		).toBeFocused();
		for (const name of [
			"Buyurtmani tasdiqlash",
			"Tayyor deb belgilash",
			"Topshirilganini belgilash",
		])
			await demo.getByRole("button", { name }).click();
		await stock(4, 0, 4);
		await expect(demo.getByRole("definition").last()).toHaveText("0 so‘m");
		await page.screenshot({ path: info.outputPath("order.png") });
		await fits();
		await demo.getByRole("button", { name: /To‘lovni qabul qilish/ }).click();
		await expect(demo.getByRole("definition").last()).toHaveText(
			"120 000 so‘m",
		);
		await demo.getByRole("button", { name: "Boshidan ko‘rish" }).click();
		await expect(
			demo.getByRole("button", { name: "Buyurtma berish" }),
		).toBeFocused();

		const plans = page.locator("#tariflar");
		await expect(plans.getByRole("heading", { level: 3 })).toHaveText([
			"Free",
			"Boshlang‘ich",
			"Pro",
			"Hamma tarifda bor",
		]);
		await expect(plans).toContainText(/81\s000\sso‘m/);
		await expect(plans).toContainText("200 MB");
		const comparison = plans.getByRole("table");
		await expect(
			comparison.getByRole("row", { name: /Xodimlar/ }).getByRole("cell"),
		).toHaveText(["Yo‘q", "2", "5"]);
		expect(
			await comparison.evaluate((table) => table.getBoundingClientRect().width),
		).toBeLessThanOrEqual(width - 40);
		const limitsButton = plans.getByRole("button", {
			name: "Barcha limitlarni solishtirish",
		});
		await expect(comparison.getByText("Variantlar")).toHaveCount(0);
		await limitsButton.click();
		await expect(
			comparison.getByRole("row", { name: /Variantlar/ }).getByRole("cell"),
		).toHaveCount(3);
		await plans.getByRole("button", { name: "Kamroq ko‘rsatish" }).click();
		await expect(limitsButton).toHaveAttribute("aria-expanded", "false");
		await expect(
			plans.getByRole("link", { name: "Bepul boshlash" }),
		).toHaveAttribute("href", /open$/);
		await page.getByText("Dasturchi kerakmi?").click();
		await expect(page.getByText(/istagan payt/)).toBeVisible();
		await fits();
		await page.screenshot({
			path: info.outputPath("landing.png"),
			fullPage: true,
		});

		await page.getByRole("button", { name: "Русский" }).click();
		await page.getByRole("button", { name: "Тёмный режим" }).click();
		await checkLogo(/selgo-text-white-/);
		await expect(title).toHaveText("Ваш магазин теперь в Telegram");
		await expect(plans).toContainText("Начальный");
		await fits();
		await page.screenshot({
			path: info.outputPath("landing-ru-dark.png"),
			fullPage: true,
		});
		await page.getByRole("link", { name: "Открыть магазин" }).last().click();
		await expect(page).toHaveURL(`${origin}/admin/sign-in`);
		await expect(page.getByLabel("Электронная почта")).toBeVisible();
		expect(errors).toEqual([]);
	});

test("the public page works when the plans do not load", async ({ page }) => {
	let ready = false;
	await serve(page, (path) =>
		path === "auth/providers"
			? providers()
			: path === "plans"
				? ready
					? { json: published }
					: { status: 503 }
				: { status: 401 },
	);
	await page.goto(`${origin}/admin`);
	const plans = page.locator("#tariflar");
	await expect(plans.getByRole("status")).toContainText("Tariflar yuklanmadi");
	ready = true;
	await plans.getByRole("button", { name: "Qayta urinish" }).click();
	await expect(plans.getByRole("heading", { name: "Pro" })).toBeVisible();
});

for (const width of [360, 1440])
	test(`a new seller creates the only store at ${width}`, async ({ page }) => {
		await page.setViewportSize({ width, height: 800 });
		const sent: { body: unknown; key?: string }[] = [];
		await serve(page, (path, route) => {
			if (path === "stores")
				return sent.length > 1 ? owned : { json: { stores: [] } };
			if (path === "organizations") {
				sent.push({
					body: route.request().postDataJSON(),
					key: route.request().headers()["idempotency-key"],
				});
				// The first answer is lost.
				return sent.length === 1
					? { status: 502 }
					: { status: 201, json: { organization_id: "org", store_id: "a" } };
			}
		});
		await page.goto(`${origin}/admin`);
		await page.getByLabel("Do‘kon nomi").fill(" Atlas ");
		await page.getByRole("radio", { name: "Kiyim" }).check();
		const create = page.getByRole("button", {
			name: /Davom etish|Qayta urinish/,
		});
		await create.click();
		await expect(page.getByRole("alert")).toContainText("Saqlanmadi");
		await create.click();
		const header = page.getByRole("banner");
		await expect(header).toContainText("Atlas");
		expect(sent[0].body).toEqual({
			name: "Atlas",
			industry: "clothing",
			locale: "uz-Latn",
		});
		expect(sent[0].key).toBeTruthy();
		expect(sent[1]).toEqual(sent[0]);
		// One store gives nothing to switch and nothing to add.
		await expect(page.getByLabel("Do‘kon nomi")).toHaveCount(0);
		await expect(header.locator("#active-store")).toHaveCount(0);
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth),
		).toBe(width);
	});

test("a second store is refused", async ({ page }) => {
	let stores: unknown[] = [];
	await serve(page, (path) => {
		if (path === "stores") return { json: { stores } };
		if (path === "organizations")
			return { status: 409, json: { error: { code: "STORE_LIMIT" } } };
	});
	await page.goto(`${origin}/admin`);
	await page.getByLabel("Do‘kon nomi").fill("Ikkinchi");
	await page.getByRole("radio", { name: "Kiyim" }).check();
	const create = page.getByRole("button", {
		name: /Davom etish|Qayta urinish/,
	});
	await create.click();
	await expect(page.getByRole("alert")).toContainText("faqat bitta do‘kon");
	// Another tab has opened the store.
	stores = [atlas];
	await create.click();
	await expect(page.getByRole("banner")).toContainText("Atlas");
	await expect(page.getByLabel("Do‘kon nomi")).toHaveCount(0);
});

for (const width of [360, 1440])
	test(`an employee opens an own store at ${width}`, async ({ page }) => {
		await page.setViewportSize({ width, height: 800 });
		const job = {
			...atlas,
			role: "seller",
			permissions: ["order.read", "catalog.read"],
		};
		const own = {
			...atlas,
			store_id: "b",
			organization_id: "org-b",
			name: "Bahor",
		};
		let stores: unknown[] = [job];
		let body: unknown;
		await serve(page, (path, route) => {
			if (path === "stores") return { json: { stores } };
			if (path === "organizations") {
				body = route.request().postDataJSON();
				stores = [{ ...job, active: false }, own];
				return {
					status: 201,
					json: { organization_id: "org-b", store_id: "b" },
				};
			}
		});
		await page.goto(`${origin}/admin/menu`);
		const open = page.getByRole("link", { name: "O‘z do‘konimni ochish" });
		await open.click();
		await page.getByLabel("Do‘kon nomi").fill("Bahor");
		await page.getByRole("radio", { name: "Kiyim" }).check();
		await page.getByRole("button", { name: "Davom etish" }).click();
		// The account now switches between the own store and the job.
		const active = page.getByRole("banner").locator("#active-store");
		await expect(active).toHaveValue("b");
		await expect(active.locator("option:enabled")).toHaveText([
			"Atlas",
			"Bahor",
		]);
		expect(body).toEqual({
			name: "Bahor",
			industry: "clothing",
			locale: "uz-Latn",
		});
		await expect(open).toHaveCount(0);
		await expect(page.getByLabel("Do‘kon nomi")).toHaveCount(0);
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth),
		).toBe(width);
	});

test("an owner gets no second store in the menu", async ({ page }) => {
	await serve(page, (path) => {
		if (path === "stores")
			return {
				json: {
					stores: [
						atlas,
						{ ...atlas, store_id: "b", active: false, role: "seller" },
					],
				},
			};
	});
	await page.goto(`${origin}/admin/menu`);
	await expect(
		page.getByRole("button", { name: "Hisob" }).first(),
	).toBeVisible();
	await expect(
		page.getByRole("link", { name: "O‘z do‘konimni ochish" }),
	).toHaveCount(0);
});

test("an invited member signs in and accepts", async ({ page }) => {
	const token = "t".repeat(43);
	let signedIn = false;
	let status = 404;
	let body: unknown;
	await serve(page, (path, route) => {
		if (!signedIn) return { status: 401 };
		if (path === "stores")
			return { json: { stores: status === 200 ? [atlas] : [] } };
		if (path === "invitations/accept") {
			body = route.request().postDataJSON();
			return status === 200
				? { json: { role: "seller" } }
				: { status, json: { error: { code: "INVITATION_NOT_FOUND" } } };
		}
		if (path === "auth/email/request") return { status: 202 };
	});
	await page.goto(`${origin}/admin/invite#${token}`);
	await expect(page.getByLabel("Email")).toBeVisible();
	signedIn = true;
	await page.getByLabel("Email").fill("new@example.org");
	await page.getByRole("button", { name: "Havola olish" }).click();
	await page.getByRole("button", { name: "Kirdim" }).click();
	const accept = page.getByRole("button", { name: "Taklifni qabul qilish" });
	await accept.click();
	await expect(page.getByRole("alert")).toContainText("Taklif yaroqsiz");
	status = 200;
	await accept.click();
	await expect(page.getByRole("banner")).toContainText("Atlas");
	expect(new URL(page.url()).hash).toBe("");
	expect(body).toEqual({ token });
});

test("an owner invites a seller and revokes the invitation", async ({
	page,
}) => {
	let body: unknown;
	let open = false;
	const calls = await serve(page, (path, route) => {
		const invitation = {
			id: "i1",
			email: "new@example.org",
			role: "seller",
			branch_ids: ["b1"],
			expires_at: "2027-01-01T00:00:00Z",
		};
		if (path === "stores") return owned;
		if (path === "branches")
			return { json: { branches: [{ id: "b1", name: "Asosiy filial" }] } };
		if (path === "staff")
			return { json: { members: [], invitations: open ? [invitation] : [] } };
		if (path === "staff/invitations") {
			body = route.request().postDataJSON();
			open = true;
			return { json: { ...invitation, token: "secret", email_sent: false } };
		}
		if (path === "staff/invitations/i1") {
			open = false;
			return { json: { id: "i1", status: "revoked" } };
		}
	});
	await page.goto(`${origin}/admin/staff`);
	const invite = page.getByRole("button", { name: "Taklif qilish" });
	await page.getByLabel("Email").fill("New@example.org");
	// A store with one branch has nothing to choose.
	await expect(invite).toBeEnabled();
	await expect(page.getByRole("checkbox")).toHaveCount(0);
	await expect(page.getByRole("main")).not.toContainText("ilial");
	await invite.click();
	await expect(page.getByLabel("Taklif havolasi")).toHaveValue(
		`${origin}/admin/invite#secret`,
	);
	await expect(page.getByRole("status").first()).toContainText(
		"xat yuborilmadi",
	);
	expect(body).toEqual({
		email: "new@example.org",
		role: "seller",
		branch_ids: ["b1"],
	});
	await page.getByRole("button", { name: "Taklifni qaytarib olish" }).click();
	await expect(
		page.getByRole("button", { name: "Taklifni qaytarib olish" }),
	).toHaveCount(0);
	expect(calls).toContain("DELETE staff/invitations/i1");
});

test("an invitation asks for a branch when the store has two", async ({
	page,
}) => {
	let body: unknown;
	await serve(page, (path, route) => {
		if (path === "stores") return { json: { stores: [atlas] } };
		if (path === "branches")
			return {
				json: {
					branches: [
						{ id: "b1", name: "Asosiy filial" },
						{ id: "b2", name: "Yunusobod" },
					],
				},
			};
		if (path === "staff") return { json: { members: [], invitations: [] } };
		if (path === "staff/invitations") {
			body = route.request().postDataJSON();
			return { json: { id: "i1", email: "new@example.org", token: "secret" } };
		}
	});
	await page.goto(`${origin}/admin/staff`);
	const invite = page.getByRole("button", { name: "Taklif qilish" });
	await page.getByLabel("Email").fill("new@example.org");
	await expect(page.getByLabel("Asosiy filial")).toBeVisible();
	await expect(invite).toBeDisabled();
	await page.getByLabel("Yunusobod").check();
	await invite.click();
	await expect(page.getByLabel("Taklif havolasi")).toBeVisible();
	expect(body).toMatchObject({ role: "seller", branch_ids: ["b2"] });
});

test("the menu follows the permissions of the role", async ({ page }) => {
	await serve(page, (path) => {
		if (path === "stores")
			return {
				json: {
					stores: [
						{
							...atlas,
							role: "courier",
							permissions: ["store.read", "delivery.read", "delivery.update"],
						},
					],
				},
			};
	});
	await page.goto(`${origin}/admin`);
	const nav = page.getByRole("navigation");
	await expect(nav.getByRole("link", { name: "Buyurtmalar" })).toHaveCount(0);
	await expect(nav.getByRole("link", { name: "Xodimlar" })).toHaveCount(0);
	await expect(
		nav.getByRole("link", { name: "Yetkazish vazifalari" }),
	).toBeVisible();
});

test("the settings have the staff, the sales, the payments, the design and the bot as tabs", async ({
	page,
}) => {
	let permissions = [
		"staff.manage",
		"store.settings_update",
		"finance.settings",
	];
	await serve(page, (path) => {
		if (path === "stores")
			return { json: { stores: [{ ...atlas, permissions }] } };
	});
	await page.setViewportSize({ width: 360, height: 800 });
	await page.goto(`${origin}/admin/menu`);
	await expect(page.getByRole("link", { name: "Xodimlar" })).toHaveCount(0);
	await page.getByRole("link", { name: "Sozlamalar" }).last().click();
	const tabs = page.getByRole("navigation", { name: "Sozlamalar" });
	await expect(tabs.getByRole("link")).toHaveText([
		"Do‘kon",
		"Xodimlar",
		"Savdo holati",
		"Savdo shartlari",
		"To‘lov usullari",
		"Do‘kon dizayni",
		"Telegram bot",
		"Tarif",
	]);
	for (const [name, path] of [
		["Xodimlar", "staff"],
		["Savdo holati", "sales"],
		["Savdo shartlari", "terms"],
		["To‘lov usullari", "payments"],
		["Do‘kon dizayni", "design"],
		["Telegram bot", "bot"],
	]) {
		await tabs.getByRole("link", { name }).click();
		await expect(page).toHaveURL(`${origin}/admin/${path}`);
		await expect(tabs.getByRole("link", { name })).toHaveAttribute(
			"aria-current",
			"page",
		);
		await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
	}
	permissions = ["store.read"];
	await page.goto(`${origin}/admin/settings`);
	await expect(
		page.getByRole("heading", { level: 1, name: "Sozlamalar" }),
	).toBeVisible();
	// Each member sees the plan of the store.
	await expect(tabs.getByRole("link")).toHaveText(["Do‘kon", "Tarif"]);
});

test("the admin keeps the language and theme after a reload", async ({
	page,
}) => {
	await serve(page, (path) => {
		if (path === "stores") return owned;
	});
	await page.goto(`${origin}/admin`);
	await page.getByRole("button", { name: "Русский" }).click();
	await page.getByRole("button", { name: "Тёмный режим" }).click();
	await page.reload();
	const html = page.locator("html");
	await expect(html).toHaveAttribute("lang", "ru");
	await expect(html).toHaveAttribute("data-theme", "dark");
	await page.goto(`${origin}/admin/sign-in`);
	await expect(html).toHaveAttribute("lang", "ru");
	await expect(html).toHaveAttribute("data-theme", "dark");
	await page.getByRole("button", { name: "O‘zbekcha" }).click();
	await expect(html).toHaveAttribute("lang", "uz-Latn");
	await page.reload();
	await expect(html).toHaveAttribute("lang", "uz-Latn");
	await expect(page.getByRole("button", { name: "Русский" })).toHaveText("RU");
});

test("the menus hide screens without a working API", async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 800 });
	await serve(page, (path) => {
		if (path === "stores")
			return {
				json: {
					stores: [{ ...atlas, permissions: undefined, role: undefined }],
				},
			};
	});
	await page.goto(`${origin}/admin/menu`);
	await expect(
		page.getByRole("navigation").getByRole("link", { name: "Moliya" }),
	).toBeVisible();
	for (const name of ["Manzillar", "Pul qaytarish", "Integratsiyalar", "Tarif"])
		await expect(page.getByRole("link", { name, exact: true })).toHaveCount(0);
});

for (const [saved, store] of [
	["", "a"],
	["b", "b"],
] as const)
	test(`a new session opens store ${store}`, async ({ page }) => {
		if (saved)
			await page.addInitScript(
				(id) => localStorage.setItem("tezroq:store", id),
				saved,
			);
		const bodies: unknown[] = [];
		let chosen = "";
		await serve(page, (path, route) => {
			if (path === "stores")
				return {
					json: {
						stores: ["a", "b"].map((id) => ({
							...atlas,
							store_id: id,
							organization_id: "org-" + id,
							name: id,
							active: id === chosen,
						})),
					},
				};
			if (path === "session/store") {
				bodies.push(route.request().postDataJSON());
				chosen = store;
				return { json: { store_id: store } };
			}
			if (path === `stores/${store}/orders`) return { json: { orders: [] } };
		});
		await page.goto(`${origin}/admin/orders`);
		await expect(page.getByRole("button", { name: "Yangilash" })).toBeEnabled();
		await page.getByRole("link", { name: "Bosh sahifa" }).first().click();
		await expect(page.getByLabel("Do‘kon")).toHaveValue(store);
		expect(bodies).toEqual([
			{ organization_id: "org-" + store, store_id: store },
		]);
		expect(
			await page.evaluate(() => localStorage.getItem("tezroq:store")),
		).toBe(store);
	});

test("a refused store switch leaves the selector open", async ({ page }) => {
	await serve(page, (path) => {
		if (path === "stores")
			return { json: { stores: [{ ...atlas, active: false }] } };
	});
	await page.goto(`${origin}/admin`);
	await expect(page.getByLabel("Do‘kon")).toHaveValue("");
	await expect(page.locator("[data-loader]")).toBeHidden();
});
