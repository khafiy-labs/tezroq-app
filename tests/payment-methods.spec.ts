import { expect, type Page, test } from "@playwright/test";
import { origin } from "./product-api";

// The API here follows contracts/openapi/payment.yaml. The card number is
// synthetic. database/payment_methods_test.go checks the real API.
const base = {
	version: 0,
	enabled: false,
	instruction: "",
	details: null as object | null,
	confirmed_at: null as string | null,
	test: null,
	issue: "",
};
const defaults = () => [
	{ ...base, method: "cash", enabled: true },
	{ ...base, method: "transfer", issue: "INCOMPLETE_DETAILS" },
	{ ...base, method: "click", issue: "PROVIDER_UNAVAILABLE" },
];

async function open(
	page: Page,
	{
		permissions = ["store.read", "finance.settings"],
		refusal,
	}: { permissions?: string[]; refusal?: { code: string; path: string } } = {},
) {
	const methods = defaults();
	const bodies: Record<string, unknown>[] = [];
	let refuse = refusal;
	await page.route(origin + "/**", (route) => {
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
							role: "finance",
							active: true,
							permissions,
						},
					],
				},
			});
		if (pathname === "/api/v1/stores/a/payment-methods")
			return route.fulfill({ json: { methods } });
		if (route.request().method() === "PATCH") {
			const body = route.request().postDataJSON();
			bodies.push(body);
			if (refuse) {
				const { code, path } = refuse;
				refuse = undefined;
				return route.fulfill({
					status: 422,
					json: { error: { code, fields: [{ path }] } },
				});
			}
			const saved = methods.find((m) => pathname.endsWith("/" + m.method));
			if (!saved) return route.fulfill({ status: 404, json: {} });
			Object.assign(saved, {
				version: saved.version + 1,
				enabled: body.enabled,
				instruction: body.instruction,
				confirmed_at: "2026-12-23T10:00:00Z",
				issue: "",
				details: body.details && {
					...body.details,
					account: undefined,
					account_mask: "•••• 3333",
				},
			});
			return route.fulfill({ json: saved });
		}
		return route.fulfill({ status: 404, json: {} });
	});
	await page.goto(`${origin}/payments`);
	return bodies;
}

test("a finance employee saves the card of the store", async ({ page }) => {
	await page.setViewportSize({ width: 360, height: 800 });
	const bodies = await open(page);
	const cash = page.getByRole("form", { name: "Naqd yoki olishda to‘lash" });
	await expect(cash.getByRole("switch")).toBeChecked();
	const click = page.getByRole("form", { name: "CLICK" });
	await expect(click.getByRole("switch")).toBeDisabled();

	const form = page.getByRole("form", { name: "Karta yoki bankka o‘tkazma" });
	await expect(form.getByRole("switch")).not.toBeChecked();
	// The fields appear only after the seller opens the method.
	await expect(form.getByLabel("Qabul qiluvchi")).toHaveCount(0);
	await form.getByRole("button", { name: /sozlash/ }).click();
	await form.getByLabel("Qabul qiluvchi").fill("ALI VALIYEV");
	await form.getByLabel("Karta raqami").fill("0000 1111 2222 3333");
	await form.getByLabel("Rekvizit do‘konga tegishli").check();
	await form.getByRole("switch").check();
	await form.getByRole("button", { name: "Saqlash" }).click();
	// A saved method closes and shows the masked number.
	await expect(form).toContainText("•••• 3333");
	await expect(form.getByLabel("Karta raqami")).toHaveCount(0);
	await form.getByRole("button", { name: /sozlash/ }).click();
	await expect(form.getByLabel("Karta raqami")).toHaveAttribute(
		"placeholder",
		"•••• 3333",
	);
	// The page forgets the number after the save.
	await expect(form.getByLabel("Karta raqami")).toHaveValue("");
	await expect(form.getByRole("switch")).toBeChecked();
	expect(bodies).toEqual([
		{
			expected_version: 0,
			enabled: true,
			instruction: "",
			confirmed: true,
			details: {
				kind: "card",
				holder: "ALI VALIYEV",
				account: "0000111122223333",
				bank: "",
			},
		},
	]);
	expect(
		await page.evaluate(
			() => document.documentElement.scrollWidth <= innerWidth,
		),
	).toBe(true);
});

test("a refused instruction is marked and nothing is lost", async ({
	page,
}) => {
	await open(page, {
		refusal: { code: "SECRET_REQUEST", path: "instruction" },
	});
	const form = page.getByRole("form", { name: "Naqd yoki olishda to‘lash" });
	await form.getByRole("button", { name: /sozlash/ }).click();
	const text = form.getByLabel("Xaridorga ko‘rsatma");
	await text.fill("CVV kodni ayting");
	await form.getByRole("button", { name: "Saqlash" }).click();
	await expect(text).toHaveAttribute("aria-invalid", "true");
	await expect(form.getByRole("alert")).toContainText("CVV, PIN");
	await expect(text).toHaveValue("CVV kodni ayting");
});

test("other employees cannot open the payment methods", async ({ page }) => {
	await open(page, { permissions: ["store.read", "store.settings_update"] });
	await expect(
		page.getByText("Bu sahifani do‘kon egasi va moliya xodimi ochadi."),
	).toBeVisible();
	await expect(page.getByRole("link", { name: "To‘lov usullari" })).toHaveCount(
		0,
	);
});
