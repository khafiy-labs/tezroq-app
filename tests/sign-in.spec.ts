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
	await expect(page.getByLabel("Do‘kon")).toHaveValue("a");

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
			return route.fulfill(api(name, route) ?? { status: 403 });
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
	await expect(page.getByLabel("Do‘kon")).toHaveValue("a");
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
	for (const path of ["", "/products", "/design", "/menu"]) {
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
		await page
			.getByRole("button", { name: width === 360 ? "Chiqish" : "Hisob" })
			.first()
			.click();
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

test("a new seller creates a store", async ({ page }) => {
	let body: unknown;
	await serve(page, (path, route) => {
		if (path === "stores") return body ? owned : { json: { stores: [] } };
		if (path === "organizations") {
			body = route.request().postDataJSON();
			return { status: 201, json: { organization_id: "org", store_id: "a" } };
		}
	});
	await page.goto(`${origin}/admin`);
	await page.getByLabel("Nomi").fill(" Atlas ");
	await page.getByRole("button", { name: "Do‘kon yaratish" }).click();
	await expect(page.getByLabel("Do‘kon")).toHaveValue("a");
	expect(body).toEqual({ name: "Atlas" });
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
	await expect(page.getByLabel("Do‘kon")).toHaveValue("a");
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
	await expect(invite).toBeDisabled();
	await page.getByLabel("Asosiy filial").check();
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
	await page.getByRole("button", { name: "Bekor qilish" }).click();
	await expect(page.getByRole("button", { name: "Bekor qilish" })).toHaveCount(
		0,
	);
	expect(calls).toContain("DELETE staff/invitations/i1");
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
