import { expect, test } from "@playwright/test";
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
