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
		if (pathname === "/api/v1/stores/a/settings")
			return route.fulfill({ json: { version: 0, layers: {} } });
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

const list = (page: Page) => page.locator("main").getByRole("list");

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
		// One store has no list, no switch and no button for another store.
		await expect(list(page)).toHaveCount(0);
		await expect(page.locator("header #active-store")).toHaveCount(0);
		await expect(page.getByRole("button", { name: /qo‘shish/ })).toHaveCount(0);
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth),
		).toBe(width);
	});

test("edit the address and the time zone", async ({ page }) => {
	const bodies = await open(page);
	const slug = page.getByLabel("Do‘kon manzili");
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
	const slug = page.getByLabel("Do‘kon manzili");
	await page.getByLabel("Do‘kon nomi").fill("Boshqa");
	await slug.fill("band-nom");
	await page.getByRole("button", { name: "Saqlash" }).click();
	await expect(
		page.getByText("Bu manzil band. Boshqasini yozing."),
	).toBeVisible();
	await expect(page.getByLabel("Do‘kon nomi")).toHaveValue("Boshqa");
	await slug.fill("bosh-nom");
	await expect(
		page.getByText("Bu manzil band. Boshqasini yozing."),
	).toHaveCount(0);
});

test("another store in the session is not edited", async ({ page }) => {
	await open(page, { active: "b" });
	await expect(page.getByRole("alert")).toContainText("Ma’lumot o‘zgardi");
	await expect(page.getByLabel("Do‘kon nomi")).toHaveCount(0);
});

test("a role without the permission sees only the store", async ({ page }) => {
	await open(page, { permissions: ["store.read"] });
	const main = page.locator("main");
	await expect(main).toContainText("store-1234");
	await expect(main.getByRole("button")).toHaveCount(0);
	await expect(page.getByLabel("Do‘kon nomi")).toHaveCount(0);
});

test("upload a logo and describe the store", async ({ page }) => {
	await open(page, {
		permissions: ["store.read", "store.settings_update", "media.write"],
	});
	let body: unknown;
	let refused = true;
	const link = "https://t.me/demo_bot/shop?startapp=atlas";
	await page.route("**/stores/a/settings", (route) => {
		if (route.request().method() !== "PATCH")
			return route.fulfill({
				json: {
					version: 2,
					layers: {
						store: { ttl: 900 },
						storefront: { color: "#166a57", logo: "https://cdn.test/old.png" },
					},
					logo_url: "https://cdn.test/old.png",
				},
			});
		body = route.request().postDataJSON();
		return route.fulfill({
			json: {
				version: 3,
				layers: {
					storefront: { color: "#166a57", logo: "", product_link: link },
				},
				storefront_options: {
					logo_media: "media-1",
					description: "Bolalar kiyimi",
					layout: "grid",
					comment: false,
				},
				logo_url: "https://cdn.test/new.png",
			},
		});
	});
	await page.route("https://cdn.test/**", (route) =>
		route.fulfill({ contentType: "image/svg+xml", body: "<svg/>" }),
	);
	await page.route("**/media/uploads", (route) =>
		route.fulfill({ status: 201, json: { id: "media-1" } }),
	);
	await page.route("**/media/media-1/complete", (route) => {
		if (refused)
			return route.fulfill({
				status: 422,
				json: { error: { code: "INVALID_IMAGE" } },
			});
		return route.fulfill({ json: { id: "media-1" } });
	});
	await page.reload();
	const logo = page.locator("form img");
	const save = page.getByRole("button", { name: "Saqlash" });
	const choose = page.getByLabel("Logotip fayli");
	await expect(logo).toHaveAttribute("src", "https://cdn.test/old.png");
	const image = {
		name: "logo.png",
		mimeType: "image/png",
		buffer: Buffer.from("png"),
	};
	await choose.setInputFiles({ ...image, mimeType: "text/plain" });
	await expect(page.getByRole("alert")).toContainText("Bu rasm emas");
	await choose.setInputFiles(image);
	await expect(page.getByRole("alert")).toContainText("Rasm o‘qilmadi");
	// A failed upload leaves nothing to save.
	await expect(save).toBeDisabled();
	refused = false;
	await choose.setInputFiles(image);
	await page.getByLabel("Qisqa tavsif").fill(" Bolalar kiyimi ");
	await page.getByLabel("Telegramdagi do‘kon havolasi").fill(link);
	await save.click();
	await expect(page.getByText("Saqlandi")).toBeVisible();
	expect(body).toEqual({
		expected_version: 2,
		schema_version: 1,
		layers: {
			store: { ttl: 900 },
			storefront: {
				color: "#166a57",
				logo: "",
				logo_media: "media-1",
				open: true,
				require_name: true,
				require_phone: true,
				product_link: link,
				description: "Bolalar kiyimi",
				layout: "grid",
				comment: false,
				pickup_address: "",
				pickup_hours: "",
			},
		},
	});
	await expect(logo).toHaveAttribute("src", "https://cdn.test/new.png");
	await expect(
		page.getByRole("link", { name: "Ochib ko‘rish" }),
	).toHaveAttribute("href", link);
	await expect(page.getByLabel("Qisqa tavsif")).toHaveValue("Bolalar kiyimi");
	await page.getByRole("button", { name: "O‘chirish" }).click();
	await expect(logo).toHaveCount(0);
	await expect(save).toBeEnabled();
	await page.getByRole("button", { name: "Bekor qilish" }).click();
	await expect(logo).toHaveCount(1);
});

for (const width of [360, 1440])
	test(`an account with two old stores can switch at ${width}`, async ({
		page,
	}) => {
		await page.setViewportSize({ width, height: 800 });
		await open(page);
		let current = "a";
		const row = (id: string) => ({
			store_id: id,
			organization_id: "org-" + id,
			name: id === "b" ? "Ikkinchi" : "Atlas",
			slug: "store-" + id,
			role: "owner",
			active: id === current,
			permissions: ["store.read", "store.settings_update"],
		});
		await page.route("**/api/v1/stores", (route) =>
			route.fulfill({ json: { stores: [row("a"), row("b")] } }),
		);
		await page.route("**/api/v1/store", (route) =>
			route.fulfill({ json: { ...row(current), time_zone: "Asia/Tashkent" } }),
		);
		await page.route("**/stores/b/settings", (route) =>
			route.fulfill({ json: { version: 0, layers: {} } }),
		);
		await page.route("**/session/store", (route) => {
			current = route.request().postDataJSON().store_id;
			return route.fulfill({ json: row(current) });
		});
		await page.reload();
		const name = page.getByLabel("Do‘kon nomi");
		await expect(name).toHaveValue("Atlas");
		await expect(page.getByRole("button", { name: /qo‘shish/ })).toHaveCount(0);
		const second = list(page).getByRole("button", { name: /Ikkinchi/ });
		// Unsaved changes of the open store come first.
		await name.fill("Atlas 2");
		await expect(second).toBeDisabled();
		await page.getByRole("button", { name: "Bekor qilish" }).click();
		await second.click();
		await expect(name).toHaveValue("Ikkinchi");
		const header = page.locator("header #active-store");
		await expect(header).toHaveValue("b");
		await header.selectOption("a");
		await expect(name).toHaveValue("Atlas");
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth),
		).toBe(width);
	});
