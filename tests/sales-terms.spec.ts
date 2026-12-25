import { expect, type Page, test } from "@playwright/test";
import { origin, overflow, serve as serveProducts, shot } from "./product-api";

// The API here follows contracts/openapi/policy.yaml and stores.yaml.
// database/opening_test.go and sales_policy_test.go check the real rules.
type Terms = {
	path: string;
	consultation: boolean;
	pickup: boolean;
	delivery: boolean;
	payments: object[];
};
type Policy = { version: number; terms: Terms; issues: object[] };
const pickupCash: Terms = {
	path: "direct",
	consultation: false,
	pickup: true,
	delivery: false,
	payments: [
		{
			method: "cash",
			timing: "receipt",
			percent: null,
			amount_minor: null,
			fulfillments: ["pickup"],
		},
	],
};
const point = { pickup_address: "Chilonzor 9", pickup_hours: "9:00–20:00" };
const choice = (method: string, issue = "") => ({
	method,
	on_receipt: method === "cash",
	prepaid: method !== "cash",
	issue,
});

async function open(
	page: Page,
	start: {
		active?: Terms;
		draft?: Terms;
		point?: object;
		delivery?: boolean;
		transfer?: string;
		permissions?: string[];
		/** Issues that the server finds in saved terms. */
		issues?: (terms: Terms) => object[];
		path?: string;
		openOffers?: { id: string; valid_until: string }[];
	} = {},
) {
	const issues = start.issues ?? (() => []);
	const policy = (version: number, terms?: Terms): Policy | null =>
		terms ? { version, terms, issues: issues(terms) } : null;
	const state = {
		version: start.draft ? 2 : start.active ? 1 : 0,
		active: policy(1, start.active),
		draft: policy(2, start.draft),
		settings: 1,
		storefront: { color: "#b83a14", open: false, ...start.point } as object,
		calls: [] as [string, unknown][],
		/** The next save meets a change from another device. */
		stale: undefined as Terms | undefined,
	};
	const view = () => ({
		version: state.version,
		active: state.active,
		open_offers: start.openOffers,
		draft: state.draft && {
			...state.draft,
			issues: issues(state.draft.terms),
		},
		choices: {
			delivery: start.delivery ?? false,
			payments: [
				choice("cash"),
				choice("transfer", start.transfer),
				choice("click", "PROVIDER_UNAVAILABLE"),
			],
		},
	});
	await page.route(`${origin}/**`, (route) => {
		const { pathname } = new URL(route.request().url());
		if (!pathname.startsWith("/api/"))
			return route.fulfill({
				path: `apps/admin/dist${
					pathname.startsWith("/assets/") ? pathname : "/index.html"
				}`,
			});
		if (pathname === "/api/v1/stores")
			return route.fulfill({
				json: {
					stores: [
						{
							store_id: "a",
							organization_id: "org",
							name: "Atlas",
							role: "owner",
							active: true,
							permissions: start.permissions ?? [
								"store.read",
								"store.settings_update",
								"finance.settings",
								"catalog.read",
							],
						},
					],
				},
			});
		const path = pathname.slice("/api/v1/stores/a/".length);
		const method = route.request().method();
		const fail = (status: number, error: object) =>
			route.fulfill({ status, json: { error } });
		if (method !== "GET" && pathname.startsWith("/api/v1/stores/a/"))
			state.calls.push([`${method} ${path}`, route.request().postDataJSON()]);
		const body = method === "GET" ? {} : route.request().postDataJSON();
		if (path === "settings") {
			if (method === "PATCH") {
				if (body.expected_version !== state.settings)
					return fail(409, { code: "STALE_CONFIG" });
				state.settings++;
				state.storefront = body.layers.storefront;
			}
			return route.fulfill({
				json: {
					version: state.settings,
					layers: { storefront: state.storefront },
				},
			});
		}
		if (path === "sales-policy/v2") return route.fulfill({ json: view() });
		if (path === "sales-policy/v2/draft") {
			if (state.stale) {
				state.version++;
				state.active = policy(state.version, state.stale);
				state.stale = undefined;
			}
			if (body.expected_version !== state.version)
				return fail(409, { code: "STALE_CONFIG" });
			state.draft = policy(++state.version, body.terms);
			return route.fulfill({ json: view() });
		}
		if (path === "sales-policy/v2/activate") {
			if (body.expected_version !== state.version || !state.draft)
				return fail(409, { code: "STALE_CONFIG" });
			state.active = state.draft;
			state.draft = null;
			return route.fulfill({ json: view() });
		}
		return route.fulfill({ status: 404, json: {} });
	});
	await page.goto(`${origin}/${start.path ?? "terms"}`);
	return state;
}
const save = (page: Page) =>
	page.getByRole("button", { name: "Saqlash", exact: true });
const way = (page: Page, name: string) => page.getByRole("switch", { name });

for (const width of [360, 1440])
	test(`the owner sets how the store sells ${width}`, async ({ page }) => {
		await page.setViewportSize({ width, height: 900 });
		const state = await open(page, {
			draft: { ...pickupCash, pickup: false, payments: [] },
			issues: ({ pickup }) =>
				pickup ? [] : [{ code: "FULFILLMENT_REQUIRED", path: "terms.pickup" }],
		});
		await expect(
			page.getByRole("region", { name: "Shartlar ishlamayapti" }),
		).toContainText("kamida bitta usulini yoqing");
		await expect(page.getByRole("radio", { name: /O‘zi/ })).toBeChecked();
		await expect(save(page)).toBeDisabled();
		// Delivery has no price yet, so the page explains why it is off.
		await expect(way(page, "Yetkazib berish")).toBeDisabled();
		await expect(page.getByText("Yetkazish narxi hali")).toBeVisible();

		await way(page, "Olib ketish").check();
		await save(page).click();
		const address = page.getByLabel("Manzil");
		await expect(address).toBeFocused();
		await expect(address).toHaveAccessibleDescription("Maydonni to‘ldiring");
		await expect(page.getByText("Kamida bitta to‘lov usulini")).toBeVisible();
		expect(state.calls).toEqual([]);

		await address.fill("Chilonzor 9");
		await page.getByLabel("Ish vaqti").fill("9:00–20:00");
		await page.getByLabel("Naqd pul").selectOption("Olganda to‘laydi");
		await page
			.getByLabel("Karta yoki bankka o‘tkazma")
			.selectOption("Bir qismi oldindan");
		// CLICK is not connected, so it is no choice.
		await expect(page.getByLabel("CLICK")).toHaveCount(0);
		await save(page).click();
		const percent = page.getByLabel("Oldindan to‘lov, summadan %");
		await expect(percent).toBeFocused();
		await percent.fill("30");
		expect(await overflow(page)).toBe(0);
		await shot(page, `savdo-shartlari-${width}`);
		await save(page).click();
		await expect(page.getByText("Saqlandi", { exact: true })).toBeVisible();
		await expect(
			page.getByRole("region", { name: "Shartlar ishlamayapti" }),
		).toHaveCount(0);
		expect(state.calls).toEqual([
			[
				"PATCH settings",
				expect.objectContaining({
					expected_version: 1,
					layers: { storefront: expect.objectContaining(point) },
				}),
			],
			[
				"PUT sales-policy/v2/draft",
				{
					expected_version: 2,
					terms: {
						...pickupCash,
						payments: [
							...pickupCash.payments,
							{
								method: "transfer",
								timing: "advance",
								percent: 30,
								amount_minor: null,
								fulfillments: ["pickup"],
							},
						],
					},
				},
			],
			["POST sales-policy/v2/activate", { expected_version: 3 }],
		]);
	});

test("equal rules of both ways are one rule, and a fixed advance stays", async ({
	page,
}) => {
	const fixed = {
		method: "transfer",
		timing: "advance",
		percent: null,
		amount_minor: "5000000",
		fulfillments: ["pickup"],
	};
	const state = await open(page, {
		active: { ...pickupCash, payments: [...pickupCash.payments, fixed] },
		point,
		delivery: true,
	});
	await expect(page.getByText(/Hozir aniq summa: 50\s000/)).toBeVisible();
	await way(page, "Yetkazib berish").check();
	await page.getByLabel("Naqd pul").last().selectOption("Olganda to‘laydi");
	await save(page).click();
	await expect(page.getByText("Saqlandi", { exact: true })).toBeVisible();
	expect(state.active?.terms).toEqual({
		...pickupCash,
		delivery: true,
		payments: [
			{ ...pickupCash.payments[0], fulfillments: ["pickup", "delivery"] },
			fixed,
		],
	});
	// The point did not change, so the settings stay as they are.
	expect(state.calls.map(([call]) => call)).toEqual([
		"PUT sales-policy/v2/draft",
		"POST sales-policy/v2/activate",
	]);
});

test("a new way to order for the whole store needs a confirmation", async ({
	page,
}) => {
	const state = await open(page, { active: pickupCash, point });
	await page.getByRole("radio", { name: /Avval kelishish/ }).check();
	await save(page).click();
	const dialog = page.getByRole("alertdialog");
	await expect(dialog).toContainText("Eski buyurtmalar o‘zgarmaydi");
	await dialog.getByRole("button", { name: "Bekor qilish" }).click();
	expect(state.calls).toEqual([]);
	await save(page).click();
	await dialog.getByRole("button", { name: "O‘zgartirish" }).click();
	await expect(page.getByText("Saqlandi", { exact: true })).toBeVisible();
	expect(state.active?.terms).toMatchObject({
		path: "quote",
		consultation: true,
	});
});

test("terms that cannot work stay a draft and tell why", async ({ page }) => {
	let priced = false;
	const state = await open(page, {
		active: { ...pickupCash, path: "quote", consultation: true },
		point,
		issues: ({ path }) =>
			path === "direct" && !priced
				? [{ code: "PRICE_REQUIRED", path: "terms.path" }]
				: [],
	});
	await page.getByRole("radio", { name: /O‘zi rasmiylashtiradi/ }).check();
	await save(page).click();
	await page
		.getByRole("alertdialog")
		.getByRole("button", { name: "O‘zgartirish" })
		.click();
	const notice = page.getByRole("region", { name: "Shartlar ishlamayapti" });
	await expect(notice).toContainText("ba’zi mahsulotlarda narx yo‘q");
	await expect(
		notice.getByRole("link", { name: "Mahsulotlarni ochish" }),
	).toHaveAttribute("href", "/products");
	expect(state.active?.terms.path).toBe("quote");
	expect(state.calls.map(([call]) => call)).toEqual([
		"PUT sales-policy/v2/draft",
	]);

	// The seller adds the price on another page and comes back.
	priced = true;
	await page.reload();
	await notice.getByRole("button", { name: "Shartlarni yoqish" }).click();
	await page
		.getByRole("alertdialog")
		.getByRole("button", { name: "O‘zgartirish" })
		.click();
	await expect(notice).toHaveCount(0);
	expect(state.active?.terms.path).toBe("direct");
});

test("a change on another device is shown before a new try", async ({
	page,
}) => {
	const state = await open(page, {
		active: pickupCash,
		point,
		transfer: undefined,
	});
	state.stale = { ...pickupCash, consultation: true };
	await page
		.getByLabel("Karta yoki bankka o‘tkazma")
		.selectOption("To‘liq oldindan");
	await save(page).click();
	await expect(page.getByRole("alert")).toContainText("boshqa joyda o‘zgardi");
	await expect(page.getByRole("radio", { name: /Ikkala usul/ })).toBeChecked();
	await expect(page.getByLabel("Karta yoki bankka o‘tkazma")).toHaveValue(
		"full",
	);
	await save(page).click();
	await expect(page.getByText("Saqlandi", { exact: true })).toBeVisible();
	expect(state.active?.terms).toMatchObject({ consultation: true });
	expect(state.active?.terms.payments).toHaveLength(2);
});

const fillProduct = async (page: Page) => {
	await page.getByRole("textbox", { name: "Nomi", exact: true }).fill("Tort");
	await page.getByLabel("Kategoriya").selectOption({ index: 1 });
	await page.getByLabel("SKU").fill("TORT");
};
test("a product with an agreed price is for sale only in a quote store", async ({
	page,
}) => {
	await serveProducts(page);
	await page.goto(`${origin}/products/new`);
	await fillProduct(page);
	const publish = page.getByRole("button", { name: "E’lon qilish" });
	await expect(publish).toBeDisabled();
	await expect(page.getByText("Narx kelishiladigan bo‘lsa")).toBeVisible();
	await page.getByLabel("Sotuv narxi").fill("0");
	await expect(publish).toBeDisabled();
	await page.getByLabel("Sotuv narxi").fill("250000");
	await expect(publish).toBeEnabled();
	await expect(page.getByText("Narx kelishiladigan bo‘lsa")).toHaveCount(0);

	await page.unrouteAll();
	const { products } = await serveProducts(page, { path: "quote" });
	page.on("dialog", (dialog) => void dialog.accept());
	await page.goto(`${origin}/products/new`);
	await fillProduct(page);
	await expect(page.getByText("Narxni xaridor bilan kelishasiz")).toBeVisible();
	await publish.click();
	await expect(page.getByText("Mahsulot e’lon qilindi")).toBeVisible();
	expect(products[0]).toMatchObject({ status: "published" });
});

test("a new product starts with the variants that the owner asked for", async ({
	page,
}) => {
	await serveProducts(page, { variants: true });
	await page.goto(`${origin}/products/new`);
	const on = page.getByRole("switch", { name: "Variantlar" });
	await expect(on).toBeChecked();
	await expect(page.getByLabel("Xususiyat nomi")).toHaveValue("Rang");
	// The page has no edit yet, so it closes without a question.
	await page.getByRole("link", { name: "Mahsulotlar" }).first().click();
	await expect(page).toHaveURL(`${origin}/products`);
	await expect(page.getByRole("alertdialog")).toHaveCount(0);
});

test("six deadlines are saved as one policy version", async ({ page }) => {
	await page.setViewportSize({ width: 360, height: 840 });
	const state = await open(page, { active: pickupCash, point });
	const cash = page.getByRole("spinbutton", { name: "Naqd bron", exact: true });
	await expect(cash).toHaveValue("1440");
	await expect(
		page.getByRole("spinbutton", { name: "Bank o‘tkazmasi", exact: true }),
	).toHaveValue("15");
	await cash.fill("0");
	await save(page).click();
	await expect(page.getByText("1 dan 525600 daqiqagacha")).toBeVisible();
	expect(state.calls).toEqual([]);
	await cash.fill("120");
	await save(page).click();
	await expect(page.getByText("Saqlandi", { exact: true })).toBeVisible();
	expect(state.active?.terms).toMatchObject({
		deadlines: {
			cash_hold_minutes: 120,
			transfer_minutes: 15,
			receipt_review_minutes: 1440,
			quote_minutes: 4320,
			individual_payment_minutes: 1440,
			pickup_minutes: 2880,
		},
	});
	await expect(cash).toHaveValue("120");
	expect(await overflow(page)).toBe(0);
});

test("active price offers explain why the seller cannot switch from quote mode", async ({
	page,
}) => {
	const state = await open(page, {
		active: { ...pickupCash, path: "quote", consultation: true },
		point,
		openOffers: [
			{
				id: "9aaaaaaa-1111-2222-3333-444444444444",
				valid_until: "2027-01-01T12:00:00Z",
			},
		],
	});
	await page.getByRole("radio", { name: /O‘zi rasmiylashtiradi/ }).check();
	await expect(
		page.getByRole("alert").filter({ hasText: "Amaldagi narx takliflari" }),
	).toContainText("#9aaaaaaa");
	await expect(save(page)).toBeDisabled();
	expect(state.calls).toEqual([]);
});
