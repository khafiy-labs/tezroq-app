import { test, expect, type Page } from "@playwright/test";
const origin = "https://admin.test";
async function open(
	page: Page,
	{
		permissions = ["store.read", "store.settings_update"],
		active = "a",
		answer,
	}: {
		permissions?: string[];
		/** The store of the session. */
		active?: string;
		answer?: { status: number; json: unknown };
	} = {},
) {
	const bodies: unknown[] = [];
	const store = {
		store_id: "a",
		organization_id: "org",
		name: "Atlas",
		slug: "store-1234",
		time_zone: "Asia/Tashkent",
		locale: "uz-Latn",
		currency: "UZS",
	};
	await page.route(origin + "/**", (route) => {
		const { pathname } = new URL(route.request().url());
		if (pathname === "/api/v1/stores")
			return route.fulfill({
				json: {
					stores: [{ ...store, role: "owner", active: true, permissions }],
				},
			});
		if (pathname === "/api/v1/store") {
			if (route.request().method() === "PATCH") {
				const body = route.request().postDataJSON();
				bodies.push(body);
				if (answer) return route.fulfill(answer);
				const { expected_store_id: _, ...change } = body;
				Object.assign(store, change);
			}
			return route.fulfill({ json: { ...store, store_id: active } });
		}
		if (pathname.startsWith("/api/")) return route.fulfill({ json: {} });
		return route.fulfill({
			path:
				"apps/admin/dist" +
				(pathname.startsWith("/assets/") ? pathname : "/index.html"),
		});
	});
	await page.goto(origin + "/settings");
	return bodies;
}

for (const width of [360, 1440])
	test("rename the store " + width, async ({ page }) => {
		await page.setViewportSize({ width, height: 800 });
		const bodies = await open(page);
		const name = page.getByLabel("Do‘kon nomi");
		const save = page.getByRole("button", { name: "Saqlash" });
		await expect(name).toHaveValue("Atlas");
		await expect(save).toBeDisabled();
		await name.fill("   ");
		await expect(page.getByText("Nomini kiriting")).toBeVisible();
		await expect(save).toBeDisabled();
		await name.fill("  Yangi Atlas ");
		await save.click();
		await expect(page.getByText("Saqlandi")).toBeVisible();
		// Only the changed field is sent.
		expect(bodies).toEqual([{ name: "Yangi Atlas", expected_store_id: "a" }]);
		await expect(name).toHaveValue("Yangi Atlas");
		await expect(page.locator("header")).toContainText("Yangi Atlas");
		await expect(page.locator("tbody")).toContainText("Yangi Atlas");
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth),
		).toBe(width);
	});

test("edit the address and the time zone", async ({ page }) => {
	const bodies = await open(page);
	const slug = page.getByLabel("Havola nomi");
	const save = page.getByRole("button", { name: "Saqlash" });
	for (const wrong of ["ab", "a--b", "-abc", "do‘kon"]) {
		await slug.fill(wrong);
		await expect(slug).toHaveAttribute("aria-invalid", "true");
		await expect(save).toBeDisabled();
	}
	await slug.fill("Atlas-Shop");
	await expect(page.getByText(/eski havolalari ishlamay/)).toBeVisible();
	await page.getByLabel("Vaqt zonasi").selectOption("Asia/Samarkand");
	await save.click();
	await expect(page.getByText("Saqlandi")).toBeVisible();
	expect(bodies).toEqual([
		{
			slug: "atlas-shop",
			time_zone: "Asia/Samarkand",
			expected_store_id: "a",
		},
	]);
});

test("a taken address keeps the typed values", async ({ page }) => {
	await open(page, {
		answer: {
			status: 409,
			json: { error: { code: "SLUG_TAKEN", field: "slug" } },
		},
	});
	const slug = page.getByLabel("Havola nomi");
	await page.getByLabel("Do‘kon nomi").fill("Boshqa");
	await slug.fill("band-nom");
	await page.getByRole("button", { name: "Saqlash" }).click();
	await expect(page.getByText("Bu havola nomi band")).toBeVisible();
	await expect(page.getByLabel("Do‘kon nomi")).toHaveValue("Boshqa");
	await slug.fill("bosh-nom");
	await expect(page.getByText("Bu havola nomi band")).toHaveCount(0);
});

test("another store in the session is not edited", async ({ page }) => {
	await open(page, { active: "b" });
	await expect(page.getByRole("alert")).toContainText("Ma’lumot o‘zgardi");
	await expect(page.getByLabel("Do‘kon nomi")).toHaveCount(0);
});

test("a role without the permission sees only the list", async ({ page }) => {
	await open(page, { permissions: ["store.read"] });
	await expect(page.locator("tbody")).toContainText("Atlas");
	await expect(page.getByLabel("Do‘kon nomi")).toHaveCount(0);
});
