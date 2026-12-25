import { expect, type Page, test } from "@playwright/test";
import { delivery, pickup } from "./options-mock";
import {
	card,
	methods,
	origin,
	payShop,
	product,
	toConfirm,
} from "./payment-mock";
import { back } from "./telegram-mock";

// database/receipts_test.go runs the server side of the same flow.
const button = (page: Page, name: string | RegExp) =>
	page.getByRole("button", { name });
const send = (page: Page) => button(page, "Chekni yuborish");
const image = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
	"base64",
);
const choose = (page: Page, name = "chek.png", type = "image/png") =>
	page
		.getByLabel("Chek rasmi", { exact: true })
		.setInputFiles({ name, mimeType: type, buffer: image });
const width = (page: Page) =>
	page.evaluate(() => document.documentElement.scrollWidth);
async function openPayment(page: Page) {
	await toConfirm(page);
	await page.getByText("Karta yoki hisobga o‘tkazma").click();
	await button(page, "Buyurtma berish").click();
	await expect(page).toHaveURL(`${origin}/status`);
	await expect(page.getByText("Pulni o‘tkazib, chek yuboring")).toBeVisible();
}

for (const size of [360, 1440])
	test(`a buyer pays by transfer and sends the receipt at ${size}px`, async ({
		page,
		context,
	}) => {
		const errors: string[] = [];
		page.on("pageerror", (e) => errors.push(e.message));
		await context.grantPermissions(["clipboard-read", "clipboard-write"]);
		await page.setViewportSize({ width: size, height: 800 });
		const state = await payShop(page);
		await toConfirm(page);
		const radio = page.getByRole("radio");
		await expect(radio).toHaveCount(2);
		await page.getByText("Karta yoki hisobga o‘tkazma").click();
		await expect(page.getByText("•••• 3333")).toBeVisible();
		await expect(page.getByText(/132\s500/)).toHaveCount(2);
		await expect(page.getByText("ALI VALIYEV")).toBeVisible();
		expect(await width(page)).toBe(size);
		await button(page, "Buyurtma berish").click();
		await expect(page).toHaveURL(`${origin}/status`);
		expect(state.checkouts[0].body).toMatchObject({
			payment_option_id: methods.transfer.option_id,
			fulfillment_option_id: pickup.option_id,
		});

		await expect(page.getByText("0000 1111 2222 3333")).toBeVisible();
		await expect(page.getByText("Oldindan to‘lov summasi")).toBeVisible();
		await button(page, "Nusxalash: Karta raqami").click();
		await expect(page.getByText("Nusxalandi")).toBeVisible();
		const copied = () => page.evaluate(() => navigator.clipboard.readText());
		expect(await copied()).toBe(card);
		await button(page, "Nusxalash: Oldindan to‘lov summasi").click();
		await expect.poll(copied).toBe("132500");

		// The file can be seen, changed and removed before it is sent.
		await expect(send(page)).toBeDisabled();
		await choose(page, "birinchi.png");
		await expect(page.getByText("birinchi.png")).toBeVisible();
		await button(page, "Chek rasmini ochish").click();
		await expect(page.getByRole("dialog")).toBeVisible();
		await back(page);
		await expect(page.getByRole("dialog")).toHaveCount(0);
		await expect(page).toHaveURL(`${origin}/status`);
		await button(page, "Rasmni olib tashlash").click();
		await expect(send(page)).toBeDisabled();
		await choose(page, "ikkinchi.png");
		await expect(page.getByText("ikkinchi.png")).toBeVisible();
		expect(state.receipts).toHaveLength(0);
		expect(await width(page)).toBe(size);

		// Two taps in one frame on a slow network.
		state.delay = 400;
		await send(page).evaluate((b: HTMLButtonElement) => {
			b.click();
			b.click();
		});
		await expect(button(page, "Chek yuborilmoqda…")).toBeDisabled();
		const waiting = page.getByRole("heading", {
			name: "Chek tekshirilmoqda",
		});
		await expect(waiting).toBeVisible();
		expect(state.receipts).toEqual([
			{ type: "image/png", bytes: image.length },
		]);
		await expect(send(page)).toHaveCount(0);
		await expect(page.getByText("Do‘kon tasdig‘i kutilmoqda")).toHaveCount(2);

		// The state and the private receipt come back after a reload.
		await page.reload();
		await expect(waiting).toBeVisible();
		await button(page, "Yuborilgan chekni ko‘rish").click();
		await expect(page.getByRole("dialog").locator("img")).toHaveAttribute(
			"src",
			/signature=/,
		);
		await back(page);
		await back(page);
		await expect(button(page, /Atlas ko‘ylak/)).toContainText(
			"Chek tekshirilmoqda",
		);
		const stored = await page.evaluate(() =>
			JSON.stringify([{ ...sessionStorage }, { ...localStorage }]),
		);
		expect(stored).not.toContain(card);
		expect(stored).not.toContain("signature");
		expect(errors).toEqual([]);
	});

test("a refused receipt shows the reason and takes another one", async ({
	page,
}) => {
	const state = await payShop(page);
	await openPayment(page);
	await choose(page);
	await send(page).click();
	await expect(page.getByText(/ikkinchi marta o‘tkazmang/)).toBeVisible();
	state.status = "rejected";
	state.attempt = {
		...state.attempt,
		status: "rejected",
		reason: "Chekdagi summa mos emas",
	};
	await page.reload();
	await expect(page.getByRole("alert")).toContainText(
		"Sabab: Chekdagi summa mos emas",
	);
	await expect(send(page)).toBeDisabled();
	await choose(page);
	await send(page).click();
	await expect(
		page.getByRole("heading", { name: "Chek tekshirilmoqda" }),
	).toBeVisible();
	expect(state.receipts).toHaveLength(2);
	expect(new Set(state.starts).size).toBe(2);

	// Only the store makes the order paid. Then the rest of the total is due.
	state.status = "partial";
	state.order = "confirmed";
	state.paid = state.due;
	state.attempt = { ...state.attempt, status: "accepted" };
	await page.reload();
	await expect(page.getByText("Qolgan to‘lov")).toBeVisible();
	state.status = "paid";
	state.paid = state.total;
	state.due = "0";
	await page.reload();
	await expect(page.getByRole("heading", { name: "To‘langan" })).toBeVisible();
	await expect(page.getByText(card.slice(0, 4))).toHaveCount(0);
	await expect(page.locator("input[type=file]")).toHaveCount(0);
});

test("a lost answer and a changed amount do not confuse the buyer", async ({
	page,
}) => {
	const state = await payShop(page);
	await openPayment(page);
	await choose(page, "chek.pdf", "application/pdf");
	await expect(page.getByRole("alert")).toContainText("Faqat JPG");
	await choose(page);
	state.faults = ["offline", { status: 422, code: "INVALID_IMAGE" }];
	await send(page).click();
	await expect(page.getByRole("alert")).toContainText("ikkinchi to‘lov");
	await send(page).click();
	await expect(page.getByRole("alert")).toContainText("Rasm o‘qilmadi");
	// A repeat after silence has the same key, so the server finds the attempt.
	expect(state.starts[1]).toBe(state.starts[0]);

	// The buyer sees the new amount before the receipt goes out.
	state.due = "10000000";
	await send(page).click();
	await expect(page.getByRole("alert")).toContainText("summasi o‘zgardi");
	await expect(page.getByText(/100\s000/)).toBeVisible();
	expect(state.receipts).toHaveLength(2);

	// The server saved the receipt, but the answer was lost.
	state.faults = ["lost", { status: 409, code: "RECEIPT_ALREADY_SENT" }];
	await send(page).click();
	await expect(page.getByRole("alert")).toContainText("Javob kelmadi");
	await send(page).click();
	await expect(
		page.getByRole("heading", { name: "Chek tekshirilmoqda" }),
	).toBeVisible();
	await expect(page.getByRole("alert")).toHaveCount(0);
});

test("cash with pickup shows one method and no choice", async ({ page }) => {
	const state = await payShop(page, { offered: [methods.cash] });
	await toConfirm(page);
	await expect(
		page.getByRole("heading", { name: "To‘lov usuli" }),
	).toBeVisible();
	await expect(page.getByText("Naqd pul")).toBeVisible();
	await expect(page.getByText("Olganda to‘laysiz")).toContainText(/265\s000/);
	await expect(page.getByRole("radio")).toHaveCount(0);
	await button(page, "Buyurtma berish").click();
	await expect(page).toHaveURL(`${origin}/status`);
	expect(state.checkouts[0].body).toMatchObject({
		payment_option_id: methods.cash.option_id,
		fulfillment_option_id: pickup.option_id,
	});
	await expect(
		page.getByText("Do‘kon tasdig‘i kutilmoqda").first(),
	).toBeVisible();
	await expect(page.locator("input[type=file]")).toHaveCount(0);
	await expect(page.getByText("To‘lanmagan")).toHaveCount(0);
});

test("the method cannot change after a lost checkout", async ({ page }) => {
	const state = await payShop(page);
	await toConfirm(page);
	await page.getByText("Karta yoki hisobga o‘tkazma").click();
	state.lostCheckout = true;
	await button(page, "Buyurtma berish").click();
	await expect(page.getByRole("alert")).toContainText("ikkinchi buyurtma");
	await expect(page.getByRole("radio").first()).toBeDisabled();
	await button(page, "Qayta urinish").click();
	await expect(page).toHaveURL(`${origin}/status`);
	expect(state.checkouts[1]).toEqual(state.checkouts[0]);
});

test("a store without a method takes no order", async ({ page }) => {
	const state = await payShop(page, { offered: [] });
	await toConfirm(page);
	await expect(page.getByRole("alert")).toContainText("To‘lov usuli yo‘q");
	await expect(button(page, "Buyurtma berish")).toBeDisabled();
	state.offered = [methods.transfer];
	await button(page, "Qayta tekshirish").click();
	await expect(page.getByText("Karta yoki hisobga o‘tkazma")).toBeVisible();
	await expect(page.getByRole("radio")).toHaveCount(0);
	await expect(button(page, "Buyurtma berish")).toBeEnabled();
});

test("a single transfer is selected with its sum and details", async ({
	page,
}) => {
	const state = await payShop(page, { offered: [methods.transfer] });
	await toConfirm(page);
	await expect(page.getByRole("radio")).toHaveCount(0);
	await expect(page.getByText("•••• 3333")).toBeVisible();
	await expect(page.getByText("ALI VALIYEV")).toBeVisible();
	await expect(page.getByText("Buyurtmadan keyin o‘tkazasiz")).toContainText(
		/132\s500/,
	);
	await button(page, "Buyurtma berish").click();
	await expect(page).toHaveURL(`${origin}/status`);
	expect(state.checkouts[0].body).toMatchObject({
		payment_option_id: methods.transfer.option_id,
	});
});

test("the buyer selects one of several methods", async ({ page }) => {
	const state = await payShop(page);
	await toConfirm(page);
	await expect(page.getByRole("radio")).toHaveCount(2);
	await expect(page.getByRole("radio", { checked: true })).toHaveCount(0);
	await expect(button(page, "To‘lov usulini tanlang")).toBeDisabled();
	await page.getByText("Naqd pul").click();
	await button(page, "Buyurtma berish").click();
	await expect(page).toHaveURL(`${origin}/status`);
	expect(state.checkouts[0].body).toMatchObject({
		payment_option_id: methods.cash.option_id,
	});
});

test("pickup alone asks for no address, point or courier", async ({ page }) => {
	const state = await payShop(page, { offered: [methods.cash] });
	await toConfirm(page);
	await expect(page.getByText("Chilonzor 9, 12-uy")).toBeVisible();
	await button(page, "O‘zgartirish").click();
	await expect(button(page, "Olib ketish")).toBeVisible();
	await expect(button(page, "Yetkazish")).toHaveCount(0);
	await expect(page.getByLabel("Yetkazish manzili")).toHaveCount(0);
	await expect(page.getByText(/xarita|kuryer/i)).toHaveCount(0);
	await page.getByText(/Davom etish/).click();
	await button(page, "Buyurtma berish").click();
	await expect(page).toHaveURL(`${origin}/status`);
	const { body } = state.checkouts[0];
	expect(body).toMatchObject({ fulfillment_option_id: pickup.option_id });
	expect(body).not.toHaveProperty("delivery");
});

test("new terms need the consent of the buyer", async ({ page }) => {
	await page.setViewportSize({ width: 360, height: 800 });
	const state = await payShop(page, { offered: [methods.cash] });
	await toConfirm(page);
	state.refusals = ["SALES_TERMS_CHANGED"];
	await button(page, "Buyurtma berish").click();
	await expect(page.getByRole("alert")).toContainText("Shartlar o‘zgardi");
	state.total = "27000000";
	state.point = { address: "Yunusobod 7", hours: "10:00–19:00" };
	state.offered = [{ ...methods.transfer, due_minor: "27000000" }];
	await button(page, "Qayta tekshirish").click();
	const alert = page.getByRole("alert");
	await expect(alert).toContainText(/Jami265\s000.*→ 270\s000/);
	await expect(alert).toContainText(
		"To‘lov usuliNaqd pul → Karta yoki hisobga o‘tkazma",
	);
	await expect(alert).toContainText(/Oldindan to‘lov0.*→ 270\s000/);
	await expect(alert).toContainText(/Chilonzor 9, 12-uy.*→ Yunusobod 7/s);
	await expect(button(page, "Buyurtma berish")).toBeDisabled();
	expect(await width(page)).toBe(360);
	expect(state.checkouts).toHaveLength(1);
	await button(page, "Yangi shartlarga roziman").click();
	await expect(alert).toHaveCount(0);
	await button(page, "Buyurtma berish").click();
	await expect(page).toHaveURL(`${origin}/status`);
	expect(state.checkouts).toHaveLength(2);
});

test("the buyer can return to the form instead of accepting new terms", async ({
	page,
}) => {
	const state = await payShop(page, { offered: [methods.cash] });
	await toConfirm(page);
	state.refusals = ["PRICE_CHANGED"];
	await button(page, "Buyurtma berish").click();
	state.total = "27000000";
	await button(page, "Qayta tekshirish").click();
	await expect(button(page, "Yangi shartlarga roziman")).toBeVisible();
	// Back to the first total, so there is nothing new to accept.
	state.total = "26500000";
	await button(page, "O‘zgartirish").click();
	await page.getByText(/Davom etish/).click();
	await expect(button(page, "Buyurtma berish")).toBeEnabled();
	await expect(page.getByRole("alert")).toHaveCount(0);
});

test("a store that stopped every way takes no order", async ({ page }) => {
	const state = await payShop(page, { offered: [methods.cash] });
	state.ways = [pickup, delivery({ Chilonzor: "1500000" })];
	await toConfirm(page);
	state.refusals = ["FULFILLMENT_UNAVAILABLE"];
	state.ways = [];
	await button(page, "Buyurtma berish").click();
	await button(page, "Boshqa usulni tanlash").click();
	await expect(page.getByRole("alert")).toContainText("topshirmaydi");
	await expect(button(page, /Davom etish/)).toBeDisabled();
	await expect(button(page, "Yetkazish")).toHaveCount(0);
	expect(state.checkouts).toHaveLength(1);
});

test("a product with an agreed price is not sold for zero", async ({
	page,
}) => {
	const state = await payShop(page);
	state.price = null;
	await page.goto(`${origin}/?tgWebAppStartParam=atlas_${product}`);
	await page.getByText("XL").click();
	await expect(button(page, "Narx so‘rov bo‘yicha")).toBeDisabled();
	await expect(page.getByText(/^0\s/)).toHaveCount(0);
});

test("an order keeps the pickup point of its confirmation", async ({
	page,
}) => {
	const state = await payShop(page, { offered: [methods.cash] });
	state.kept = { address: "Eski manzil 1", hours: "9:00–18:00" };
	await toConfirm(page);
	await button(page, "Buyurtma berish").click();
	await expect(page.getByText("Eski manzil 1")).toBeVisible();
	await expect(page.getByText("Chilonzor 9, 12-uy")).toHaveCount(0);
});

test("ordinary transfer displays the deadline and blocks an expired proof", async ({
	page,
}) => {
	const state = await payShop(page);
	await page.clock.setFixedTime(new Date("2026-12-24T10:00:00Z"));
	state.paymentDeadline = "2026-12-24T10:15:00Z";
	await openPayment(page);
	await expect(page.getByText("To‘lov uchun qolgan vaqt")).toBeVisible();
	await expect(page.getByText("15:00", { exact: true })).toBeVisible();
	state.paymentExpired = true;
	await page.reload();
	await expect(
		page.getByRole("heading", { name: "To‘lov muddati tugadi" }),
	).toBeVisible();
	await expect(page.getByText(/Pulni qayta o‘tkazmang/)).toBeVisible();
	await expect(page.locator("input[type=file]")).toHaveCount(0);
	expect(state.starts).toHaveLength(0);
});
test("proof review deadline never asks for a second payment", async ({
	page,
}) => {
	const state = await payShop(page);
	await openPayment(page);
	await choose(page);
	await send(page).click();
	await expect(
		page.getByRole("heading", { name: "Chek tekshirilmoqda" }),
	).toBeVisible();
	state.attempt = {
		...state.attempt,
		review_due_at: "2026-12-25T10:15:00Z",
		review_overdue_at: "2026-12-25T10:16:00Z",
	};
	await page.reload();
	await expect(page.getByText(/Tekshiruv muddati/)).toBeVisible();
	await expect(page.getByText(/Tekshiruv kechikmoqda/)).toBeVisible();
	await expect(send(page)).toHaveCount(0);
	expect(state.receipts).toHaveLength(1);
});

test("a rejected receipt waits for verified retry permission", async ({
	page,
}) => {
	await page.clock.setFixedTime(new Date("2026-12-24T10:00:00Z"));
	const state = await payShop(page);
	await openPayment(page);
	await choose(page);
	await send(page).click();
	await expect(
		page.getByRole("heading", { name: "Chek tekshirilmoqda" }),
	).toBeVisible();
	state.status = "rejected";
	state.retryBlocked = true;
	state.attempt = {
		...state.attempt,
		status: "rejected",
		reason: "Bankni tekshirish kerak",
	};
	await page.reload();
	await expect(page.getByText(/Bankni tekshirish kerak/)).toBeVisible();
	await expect(page.getByText(/Do‘kon pul kelganini tekshirib/)).toBeVisible();
	await expect(send(page)).toHaveCount(0);
	state.retryBlocked = false;
	state.retryUntil = "2026-12-24T11:00:00Z";
	await page.reload();
	await expect(page.getByText("Chekni qayta yuborish uchun")).toBeVisible();
	// Hour-plus deadlines intentionally use a readable hours/minutes label.
	await expect(page.getByText("1 soat 0 daq", { exact: true })).toBeVisible();
	await page.clock.setFixedTime(new Date("2026-12-24T10:00:01Z"));
	await page.reload();
	await expect(page.getByText("59:59", { exact: true })).toBeVisible();
	await choose(page);
	await send(page).click();
	await expect(
		page.getByRole("heading", { name: "Chek tekshirilmoqda" }),
	).toBeVisible();
	expect(state.receipts).toHaveLength(2);
});
