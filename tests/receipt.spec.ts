import { expect, type Page, test } from "@playwright/test";
import { pickup } from "./options-mock";
import { card, methods, origin, payShop, toConfirm } from "./payment-mock";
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
		await expect(page.getByText("Avans summasi")).toBeVisible();
		await button(page, "Nusxalash: Karta raqami").click();
		await expect(page.getByText("Nusxalandi")).toBeVisible();
		const copied = () => page.evaluate(() => navigator.clipboard.readText());
		expect(await copied()).toBe(card);
		await button(page, "Nusxalash: Avans summasi").click();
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
			name: "To‘lov tekshirilmoqda",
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
			"To‘lov tekshirilmoqda",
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
		page.getByRole("heading", { name: "To‘lov tekshirilmoqda" }),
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
		page.getByRole("heading", { name: "To‘lov tekshirilmoqda" }),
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
	await expect(page.getByText("To‘lov kutilmoqda")).toHaveCount(0);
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
