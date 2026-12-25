import { expect, type Page, test } from "@playwright/test";
import { type PlanRequest, planRequest, storePlan } from "./plan-mock";
import { overflow, shot } from "./product-api";

// The API here follows contracts/openapi/plan.yaml.
// database/plan_request_test.go checks the real rules.
const origin = "https://plan.test";
type Options = NonNullable<Parameters<typeof storePlan>[0]>;
type Call = { path: string; key?: string; body: Record<string, unknown> };

async function open(
	page: Page,
	options: Options = {},
	more: { closed?: PlanRequest[]; permissions?: string[]; at?: string } = {},
) {
	const server = {
		options,
		closed: more.closed ?? [],
		calls: [] as Call[],
		/** Refuses the next change. Status 0 saves it and drops the answer. */
		refusal: undefined as [number, string, string?] | undefined,
		/** Status of the next read. */
		broken: 0,
		paths: [] as string[],
	};
	await page.route(`${origin}/**`, async (route) => {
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
							name: "Rayhon Cakes",
							active: true,
							permissions: more.permissions ?? [
								"store.read",
								"store.settings_update",
								"plan.manage",
							],
						},
					],
				},
			});
		if (!pathname.includes("/plan"))
			return route.fulfill({ status: 404, json: {} });
		server.paths.push(pathname);
		const path = pathname.slice("/api/v1/stores/a/plan".length);
		if (route.request().method() === "GET") {
			if (server.broken) {
				const status = server.broken;
				server.broken = 0;
				return route.fulfill({ status, json: { error: { code: "ERROR" } } });
			}
			return route.fulfill({
				json: path
					? {
							requests: [
								...(server.options.request ? [server.options.request] : []),
								...server.closed,
							],
						}
					: storePlan(server.options),
			});
		}
		const body = route.request().postDataJSON();
		const key = route.request().headers()["idempotency-key"];
		const repeated = server.calls.some((call) => key && call.key === key);
		server.calls.push({ path, key, body });
		const refusal = server.refusal;
		server.refusal = undefined;
		if (refusal?.[0])
			return route.fulfill({
				status: refusal[0],
				json: { error: { code: refusal[1], field: refusal[2] } },
			});
		if (path.endsWith("/cancel")) {
			const cancelled = planRequest({
				...server.options.request,
				status: "cancelled",
				version: 2,
				closed_at: "2026-12-25T07:00:00Z",
			});
			server.closed = [cancelled, ...server.closed];
			server.options = { ...server.options, request: undefined };
			return route.fulfill({ json: cancelled });
		}
		if (server.options.request && !repeated)
			return route.fulfill({
				status: 409,
				json: { error: { code: "PLAN_REQUEST_OPEN" } },
			});
		const contact = body.contact as { kind: string; value: string };
		const request = planRequest({
			plan_code: body.plan_code,
			contact_kind: contact.kind,
			contact: contact.value,
			note: body.note || null,
		});
		server.options = { ...server.options, request };
		if (refusal) return route.abort();
		return route.fulfill({ status: 201, json: request });
	});
	await page.goto(`${origin}/${more.at ?? "plan"}`);
	return server;
}
const card = (page: Page, name: string | RegExp) =>
	page
		.getByRole("main")
		.locator("section")
		.filter({ has: page.getByRole("heading", { level: 2, name }) });
const dialog = (page: Page) => page.getByRole("alertdialog");
const ask = (page: Page, plan: string) =>
	page.getByRole("button", { name: `Ariza yuborish: ${plan}` });
const contact = (page: Page) =>
	dialog(page).getByRole("textbox", { name: "Kontakt" });
const send = (page: Page) =>
	dialog(page).getByRole("button", { name: "Ariza yuborish" });

for (const width of [360, 390, 1440])
	test(`the owner reads the plan and sends a request ${width}`, async ({
		page,
	}) => {
		await page.setViewportSize({ width, height: 900 });
		const server = await open(
			page,
			{ used: { products: 36, orders: 21, categories: 9 } },
			{ at: "settings" },
		);
		await page
			.getByRole("navigation", { name: "Sozlamalar" })
			.getByRole("link", { name: "Tarif", exact: true })
			.click();
		const now = card(page, "Hozirgi tarif");
		await expect(now).toContainText("Free");
		await expect(now).toContainText("Bepul");
		await expect(now).not.toContainText("gacha amal qiladi");
		const usage = card(page, "Ishlatilgan");
		const bar = (name: string) => usage.getByRole("progressbar", { name });
		await expect(bar("Mahsulotlar")).toHaveAttribute(
			"aria-valuetext",
			"36 / 50",
		);
		const line = (text: string) =>
			usage.getByRole("listitem").filter({ hasText: text });
		await expect(line("Mahsulotlar")).toContainText("70% dan ko‘pi");
		await expect(line("Kategoriyalar")).toContainText("90% dan ko‘pi");
		await expect(line("Buyurtmalar")).toContainText("Limit tugadi");
		await expect(line("Buyurtmalar")).toContainText(
			"01.01.2027 kuni yangilanadi",
		);
		await expect(line("Xodimlar")).toContainText("Tarifda yo‘q");
		await expect(line("Rasmlar hajmi")).toContainText("0 MB / 200 MB");
		await expect(line("Bitta mahsulotda rasm")).toContainText("4 tagacha");
		const offers = card(page, "Tariflar");
		await expect(offers).toContainText(/79\s000\sso‘m \/ oy/);
		await expect(offers).toContainText(/149\s000\sso‘m \/ oy/);
		await expect(offers).toContainText("Ariza pul yechmaydi");
		// A plan has no checkout and no invoice.
		await expect(
			page.getByRole("button", { name: /to‘la|sotib|karta/i }),
		).toHaveCount(0);
		await expect(ask(page, "Free")).toHaveCount(0);
		expect(await overflow(page)).toBe(0);
		await shot(page, `tarif-${width}`);

		await ask(page, "Pro").click();
		await expect(dialog(page)).toContainText("Bu to‘lov emas");
		await send(page).click();
		await expect(dialog(page)).toContainText("Kontaktni tekshiring");
		await expect(contact(page)).toBeFocused();
		await contact(page).fill("@rayhon");
		await dialog(page).getByLabel("Izoh").fill("Kechqurun yozing");
		await send(page).click();
		await expect(dialog(page)).toContainText("Roziliksiz");
		expect(server.calls).toEqual([]);
		await dialog(page).getByRole("checkbox").check();
		expect(await overflow(page)).toBe(0);
		await shot(page, `tarif-ariza-${width}`);
		await send(page).dblclick();
		const request = card(page, "Ariza: Pro");
		await expect(request).toContainText("Yuborildi");
		await expect(request).toContainText("@rayhon");
		await expect(request).toContainText("Kechqurun yozing");
		expect(server.calls.map(({ path, body }) => [path, body])).toEqual([
			[
				"/requests",
				{
					plan_code: "pro",
					plan_version: 1,
					contact: { kind: "telegram", value: "@rayhon" },
					note: "Kechqurun yozing",
					consent: true,
				},
			],
		]);
		// The request is not the plan.
		await expect(now).toContainText("Free");
		await expect(ask(page, "Pro")).toHaveCount(0);

		await page.reload();
		await expect(request).toContainText("Yuborildi");
		await expect(ask(page, "Boshlang‘ich")).toHaveCount(0);

		await page.getByRole("button", { name: "Arizani bekor qilish" }).click();
		await dialog(page)
			.getByRole("button", { name: "Arizani bekor qilish", exact: true })
			.click();
		await expect(card(page, "Avvalgi arizalar")).toContainText(
			"Bekor qilingan",
		);
		await expect(ask(page, "Pro")).toBeVisible();
		expect(server.calls.at(-1)).toMatchObject({
			path: `/requests/${planRequest().id}/cancel`,
			body: { version: 1 },
		});
	});

test("the keyboard sends a request with the verified contact", async ({
	page,
}) => {
	const server = await open(page, {
		contacts: [{ kind: "email", value: "ega@example.com", verified: true }],
	});
	const button = ask(page, "Boshlang‘ich");
	await button.focus();
	await page.keyboard.press("Enter");
	await expect(contact(page)).toHaveValue("ega@example.com");
	await page.keyboard.press("Escape");
	await expect(dialog(page)).toHaveCount(0);
	await expect(button).toBeFocused();
	await page.keyboard.press("Enter");
	await dialog(page).getByRole("checkbox").focus();
	await page.keyboard.press("Space");
	await contact(page).press("Enter");
	await expect(card(page, "Ariza: Boshlang‘ich")).toBeVisible();
	expect(server.calls).toHaveLength(1);
});

test("a lost answer keeps the form, and the retry makes no second request", async ({
	page,
}) => {
	const server = await open(page);
	await ask(page, "Pro").click();
	await dialog(page).getByLabel("Bog‘lanish usuli").selectOption("phone");
	await contact(page).fill("90 123 45 67");
	await dialog(page).getByRole("checkbox").check();
	server.refusal = [0, ""];
	await send(page).click();
	await expect(dialog(page).getByRole("alert")).toContainText(
		"Javob kelmadi. Internetni tekshirib, qayta urining.",
	);
	await expect(contact(page)).toHaveValue("90 123 45 67");
	await send(page).click();
	await expect(card(page, "Ariza: Pro")).toBeVisible();
	const [first, second] = server.calls;
	expect(first.key).toBeTruthy();
	expect(second.key).toBe(first.key);
});

test("the server refuses a contact, a changed plan and a second request", async ({
	page,
}) => {
	const server = await open(page);
	await ask(page, "Pro").click();
	await contact(page).fill("x");
	await dialog(page).getByRole("checkbox").check();
	server.refusal = [422, "INVALID_PLAN_REQUEST", "contact"];
	await send(page).click();
	await expect(dialog(page)).toContainText("Kontaktni tekshiring");
	await expect(contact(page)).toBeFocused();
	await contact(page).fill("@rayhon");

	server.refusal = [409, "PLAN_CHANGED"];
	server.options = { ...server.options, version: 2 };
	await send(page).click();
	await expect(dialog(page).getByRole("alert")).toContainText(
		"Tarif shartlari yangilandi",
	);
	// Another tab sent a request in the meantime.
	server.options = {
		...server.options,
		request: planRequest({ plan_code: "start", status: "contacting" }),
	};
	await send(page).click();
	await expect(dialog(page)).toHaveCount(0);
	await expect(card(page, "Ariza: Boshlang‘ich")).toContainText(
		"Bog‘lanilmoqda",
	);
	expect(server.calls.map(({ body }) => body.plan_version)).toEqual([1, 1, 2]);
});

test("staff sees the plan and its usage only", async ({ page }) => {
	const server = await open(
		page,
		{ owner: false, used: { products: 10 } },
		{ permissions: ["store.read", "catalog.read"] },
	);
	await expect(card(page, "Ishlatilgan")).toContainText("10 / 50");
	await expect(
		page.getByText("Boshqa tarifni faqat do‘kon egasi so‘raydi."),
	).toBeVisible();
	await expect(card(page, "Tariflar")).toHaveCount(0);
	await expect(page.getByRole("button", { name: /ariza/i })).toHaveCount(0);
	expect(server.paths).toEqual(["/api/v1/stores/a/plan"]);
});

test("a plan after its end tells what happens, in Russian on a phone", async ({
	page,
}) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await page.addInitScript(() => localStorage.setItem("tezroq:lang", "ru"));
	await open(
		page,
		{
			code: "start",
			expired: true,
			ends_at: "2026-12-24T19:00:00Z",
			access_until: "2026-12-27T19:00:00Z",
			enforced: false,
		},
		{
			closed: [
				planRequest({ status: "rejected", closed_at: "2026-12-20T10:00:00Z" }),
			],
		},
	);
	const now = card(page, "Текущий тариф");
	await expect(now).toContainText("Начальный");
	await expect(now).toContainText("Срок истёк");
	await expect(now).toContainText("28.12.2026, 00:00");
	await expect(card(page, "Использование")).toContainText(
		"Пока лимиты только показаны",
	);
	await expect(card(page, "Прошлые заявки")).toContainText("Отклонена");
	await expect(
		page.getByRole("button", { name: "Запросить продление: Начальный" }),
	).toBeVisible();
	expect(await overflow(page)).toBe(0);
	await shot(page, "tarif-ru-390");
});

test("a failed load has a retry", async ({ page }) => {
	const server = await open(page);
	await expect(card(page, "Hozirgi tarif")).toBeVisible();
	server.broken = 403;
	await page.reload();
	await page.getByRole("button", { name: "Qayta urinish" }).click();
	await expect(card(page, "Hozirgi tarif")).toBeVisible();
});
