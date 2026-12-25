import { expect, test } from "@playwright/test";
const id = "11111111-2222-4333-8444-555555555555";
const order = "99999999-2222-4333-8444-555555555555";
const row = {
	attempt_id: id,
	order_id: order,
	order_number: 1001,
	customer: "Sinov mijoz",
	amount_minor: "5000000",
	currency: "UZS",
	submitted_at: "2026-12-24T00:00:00Z",
	review_due_at: "2026-12-25T00:00:00Z",
	review_overdue_at: "2026-12-25T00:01:00Z",
	total_minor: "5000000",
	advance_minor: "0",
	due_minor: "5000000",
	order_status: "pending",
};
for (const width of [360, 1440])
	test("seller receipt decision " + width, async ({ page }) => {
		await page.setViewportSize({ width, height: 800 });
		let items = [row];
		let rejected = false;
		const writes: unknown[] = [];
		let permitted = true;
		await page.route("**/*", (route) => {
			const req = route.request();
			const path = new URL(req.url()).pathname;
			if (path === "/fake-receipt.png")
				return route.fulfill({
					contentType: "image/svg+xml",
					body: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="60"><rect width="40" height="60" fill="white"/></svg>',
				});
			if (!path.startsWith("/api/"))
				return route.fulfill({
					path:
						"apps/admin/dist" +
						(path.startsWith("/assets/") ? path : "/index.html"),
				});
			if (path === "/api/v1/stores")
				return route.fulfill({
					json: {
						stores: [
							{
								store_id: "shop",
								name: "Sinov",
								active: true,
								permissions: permitted
									? ["finance.read", "finance.record"]
									: ["finance.read"],
							},
						],
					},
				});
			if (path.endsWith("/payment-receipts"))
				return route.fulfill({ json: { items, pending: items.length } });
			if (path.endsWith("/image"))
				return route.fulfill({
					json: {
						url: "https://admin.test/fake-receipt.png",
						preview_url: "https://admin.test/fake-receipt.png",
					},
				});
			if (path.endsWith("/review")) {
				writes.push(req.postDataJSON());
				items = [];
				return route.fulfill({
					json: {
						attempt_id: id,
						status: rejected ? "rejected" : "accepted",
						stock_review: !rejected,
						...(rejected
							? {
									retry_until: "2026-12-25T01:00:00Z",
									no_money_confirmed: true,
								}
							: {}),
					},
				});
			}
			return route.fulfill({ json: { items: [] } });
		});
		await page.goto("https://admin.test/transactions");
		await expect(
			page.getByRole("heading", { name: "Tekshirilayotgan cheklar · 1" }),
		).toBeVisible();
		await expect(page.getByText(/Tekshiruv kechikdi/)).toBeVisible();
		await page.getByRole("button", { name: "Chekni ko‘rish" }).click();
		await expect(
			page.getByRole("img", { name: "Xaridor yuborgan chek" }),
		).toBeVisible();
		await expect(
			page.getByRole("button", { name: "To‘lovni qayd etish" }),
		).toBeDisabled();
		await page.getByLabel("Bank tranzaksiya raqami").fill("TEST-123");
		await expect(
			page.getByRole("button", { name: "To‘lovni qayd etish" }),
		).toBeDisabled();
		if (width === 360) {
			await page
				.getByRole("button", { name: "Rad etish", exact: true })
				.click();
			rejected = true;
			await expect(
				page.getByRole("button", { name: "Chekni rad etish" }),
			).toBeDisabled();
			await page.getByLabel("Rad etish sababi").fill("Summa mos emas");
			await page
				.getByLabel(/Bank hisobida ushbu chek bo‘yicha pul tushmaganini/)
				.check();
			await page.getByRole("button", { name: "Chekni rad etish" }).click();
			await expect(
				page.getByRole("status").filter({ hasText: "Chek rad etildi" }),
			).toBeVisible();
			expect(writes).toEqual([
				{
					decision: "rejected",
					reference: "",
					reason: "Summa mos emas",
					no_money_confirmed: true,
				},
			]);
		} else {
			await page
				.getByLabel("Bankka haqiqatan tushgan summa (so‘m)")
				.fill("32000");
			await expect(page.getByText(/Haqiqiy summa hisoblanadi/)).toBeVisible();
			await page
				.getByLabel("Bank hisobida aynan shu summa tushganini tekshirdim.")
				.check();
			await page.getByRole("button", { name: "To‘lovni qayd etish" }).click();
			await expect(
				page
					.getByRole("status")
					.filter({ hasText: "Bron holatini tekshiring" }),
			).toBeVisible();
			expect(writes).toEqual([
				{
					decision: "accepted",
					reference: "TEST-123",
					reason: "",
					received_minor: "3200000",
				},
			]);
		}
		await expect(page.getByText("Tekshirish uchun chek yo‘q.")).toBeVisible();
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth),
		).toBe(width);
		permitted = false;
		await page.reload();
		await expect(
			page.getByRole("heading", { name: /Tekshirilayotgan cheklar/ }),
		).toHaveCount(0);
	});
