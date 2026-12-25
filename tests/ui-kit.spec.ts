import { expect, test } from "@playwright/test";
import {
	durationName,
	formatDuration,
	formatMoney,
	formatQuantity,
	formatSize,
	groupMoney,
	joinDuration,
	parseMoney,
	parseQuantity,
	splitDuration,
} from "../packages/ui/format";
import { stepQuantity } from "../packages/ui/inputs";
import {
	repeatedSkus,
	skuCodes,
	variantRows,
} from "../packages/ui/product-variants";
import { contrast, storeTheme } from "../packages/ui/store-theme";

const NBSP = "\u00a0";

test("money and quantity formats avoid floating point", () => {
	const uzs = (amount_minor: string) => ({
		amount_minor,
		currency: "UZS" as const,
	});
	expect(formatMoney(uzs("12500000"))).toBe(`125${NBSP}000${NBSP}so‘m`);
	expect(formatMoney(uzs("12500000"), "ru")).toBe(`125${NBSP}000${NBSP}сум`);
	expect(formatMoney(uzs("-2550000"))).toBe(`\u221225${NBSP}500${NBSP}so‘m`);
	expect(formatMoney(uzs("12525"))).toBe(`125,25${NBSP}so‘m`);
	expect(formatMoney(uzs("5"))).toBe(`0,05${NBSP}so‘m`);
	expect(formatMoney(uzs("900719925474099312345"))).toBe(
		`9${NBSP}007${NBSP}199${NBSP}254${NBSP}740${NBSP}993${NBSP}123,45${NBSP}so‘m`,
	);
	expect(() => formatMoney(uzs("1.5"))).toThrow();
	expect(formatQuantity("1.250000")).toBe("1,25");
	expect(formatQuantity("2")).toBe("2");
	expect(stepQuantity("1.25", "0.25", 1)).toBe("1.5");
	expect(stepQuantity("0.1", "0.2", 1)).toBe("0.3");
	expect(stepQuantity("0.25", "0.25", -1, "0.25")).toBe("0.25");
	expect(stepQuantity("1.9", "0.25", 1, "0", "2")).toBe("2");
});

test("typed money and quantities become API text", () => {
	expect(parseMoney("189 000")).toBe("18900000");
	expect(parseMoney(`189${NBSP}000`)).toBe("18900000");
	expect(parseMoney(" 125,5 ")).toBe("12550");
	expect(parseMoney("0")).toBe("0");
	// More digits than a JavaScript number keeps.
	expect(parseMoney("9007199254740993")).toBe("900719925474099300");
	for (const wrong of ["", "-1", "1.234", "12a", "1e3", "1,2,3"])
		expect(parseMoney(wrong), wrong).toBeUndefined();
	expect(groupMoney("189000")).toBe(`189${NBSP}000`);
	expect(groupMoney("12a")).toBe("12a");
	expect(parseQuantity("3,5")).toBe("3.5");
	expect(parseQuantity("1 200")).toBe("1200");
	expect(parseQuantity("0,000")).toBe("0");
	for (const wrong of ["", "-1", "1,1234567", "kg"])
		expect(parseQuantity(wrong), wrong).toBeUndefined();
});

test("a time limit uses the largest unit that gives a whole number", () => {
	const table: [number, string, string][] = [
		[1, "1 daqiqa", "1 минута"],
		[15, "15 daqiqa", "15 минут"],
		[22, "22 daqiqa", "22 минуты"],
		[60, "1 soat", "1 час"],
		[90, "90 daqiqa", "90 минут"],
		[120, "2 soat", "2 часа"],
		[300, "5 soat", "5 часов"],
		[1440, "1 kun", "1 день"],
		[1500, "25 soat", "25 часов"],
		[2880, "2 kun", "2 дня"],
		[4320, "3 kun", "3 дня"],
		[7200, "5 kun", "5 дней"],
		[15840, "11 kun", "11 дней"],
		[30240, "21 kun", "21 день"],
		[525600, "365 kun", "365 дней"],
	];
	for (const [minutes, uz, ru] of table) {
		expect(formatDuration(minutes)).toBe(uz.replace(" ", NBSP));
		expect(formatDuration(minutes, "ru")).toBe(ru.replace(" ", NBSP));
	}
	// The form keeps each number of minutes.
	for (let minutes = 1; minutes <= 10_000; minutes++) {
		const { value, unit } = splitDuration(minutes);
		expect(joinDuration(value, unit)).toBe(minutes);
	}
	expect(durationName(0, "day", "ru")).toBe("дней");
});

test("file sizes round up", () => {
	expect(formatSize(2.1 * 1024 * 1024)).toBe(`2,1${NBSP}MB`);
	expect(formatSize(14 * 1024 * 1024, "ru")).toBe(`14${NBSP}МБ`);
	expect(formatSize(10 * 1024 * 1024 + 1)).toBe(`10,1${NBSP}MB`);
	expect(formatSize(1)).toBe(`1${NBSP}KB`);
});

test("SKU codes stay short and never repeat", () => {
	expect(skuCodes(["Qora", "Oq", "Ko‘k"])).toEqual(["QOR", "OQ", "KOK"]);
	expect(skuCodes(["S", "M", "L", "XL"])).toEqual(["S", "M", "L", "XL"]);
	expect(skuCodes(["XXXL", "XXXXL"])).toEqual(["XXX", "XXXX"]);
	expect(skuCodes(["Qora", "Qoramtir", "QORA"])).toEqual([
		"QOR",
		"QORA",
		"QORA2",
	]);
	expect(skuCodes(["Чёрный", "Белый"])).toEqual(["CHY", "BEL"]);
	expect(skuCodes(["1000 ml", "1500 ml", "№"])).toEqual([
		"1000ML",
		"1500ML",
		"3",
	]);
});

test("variant rows for one, two and three attributes", () => {
	const color = { key: "a", name: "Rang", values: ["Qora", "Oq"] };
	const size = { key: "b", name: " O‘lcham ", values: ["S", "M", "L"] };
	const sleeve = { key: "c", name: "Yeng", values: ["Kalta", "Uzun"] };
	const rows = (attributes: (typeof color)[], edits = {}, sku = "KOY-014") =>
		variantRows({ on: true, attributes, edits }, sku, "189 000");
	expect(rows([])).toEqual([]);
	expect(rows([size]).map(({ name }) => name)).toEqual(["S", "M", "L"]);
	const two = rows([color, size]);
	expect(two).toHaveLength(6);
	expect(two[4]).toMatchObject({
		name: "Oq M",
		sku: "KOY-014-OQ-M",
		price: "189 000",
		options: { Rang: "Oq", "O‘lcham": "M" },
	});
	const three = rows([color, size, sleeve]);
	expect(three).toHaveLength(12);
	expect(three[0]).toMatchObject({
		name: "Qora, S, Kalta",
		sku: "KOY-014-QOR-S-KAL",
	});
	// An attribute without values changes nothing.
	expect(rows([color, { ...size, values: [] }])).toHaveLength(2);
	const edits = { [two[0].key]: { sku: "KOY-014-OQ-M ", price: "1" } };
	const edited = rows([color, size], edits, "NEW");
	expect(edited[0]).toMatchObject({ sku: "KOY-014-OQ-M ", price: "1" });
	expect(edited[1].sku).toBe("NEW-QOR-M");
	expect([...repeatedSkus(edited)]).toEqual([]);
	expect([...repeatedSkus(rows([color, size], edits))]).toEqual([
		"KOY-014-OQ-M",
	]);
});

test("store colours stay readable in both schemes", () => {
	const panel = { light: "#ffffff", dark: "#1e2026" };
	const levels = ["00", "33", "66", "99", "cc", "ff"];
	for (const r of levels)
		for (const g of levels)
			for (const b of levels)
				for (const scheme of ["light", "dark"] as const) {
					const color = `#${r}${g}${b}`;
					const t = storeTheme(color, scheme);
					const where = `${color} ${scheme}`;
					expect(
						contrast(t["on-accent"], t.accent),
						where,
					).toBeGreaterThanOrEqual(4.5);
					expect(
						contrast(t["on-accent"], t["accent-hover"]),
						where,
					).toBeGreaterThanOrEqual(4.5);
					expect(
						contrast(t["on-accent"], t["accent-active"]),
						where,
					).toBeGreaterThanOrEqual(4.5);
					expect(
						contrast(t.accent, panel[scheme]),
						where,
					).toBeGreaterThanOrEqual(3);
					expect(contrast(t.link, panel[scheme]), where).toBeGreaterThanOrEqual(
						4.5,
					);
					expect(
						contrast(t.link, t["accent-soft"]),
						where,
					).toBeGreaterThanOrEqual(4.5);
				}
	expect(storeTheme("#008342", "light").adjusted).toBe(false);
	expect(storeTheme("#ffeb3b", "light").adjusted).toBe(true);
});

test("ui kit components behave", async ({ page }) => {
	const { createServer } = await import("vite");
	const server = await createServer({
		configFile: false,
		// Specs run at the same time and must not share the dependency cache.
		cacheDir: "node_modules/.vite-ui-kit",
		server: { host: "127.0.0.1", port: 0 },
	});
	try {
		await server.listen();
		const fixture = `
<div id="root"></div><script type="module">
import {createElement as h, useState} from "react";
import {createRoot} from "react-dom/client";
import {QuantityStepper} from "/packages/ui/inputs.tsx";
import {PriceBreakdown} from "/packages/ui/order.tsx";
import {VariantPicker, ReservationTimer} from "/packages/ui/storefront.tsx";
import {MediaUploader} from "/packages/ui/components.tsx";
const m = (amount_minor) => ({amount_minor, currency: "UZS"});
function App() {
	const [qty, setQty] = useState("1.75");
	const [sel, setSel] = useState({size: "M"});
	const [files, setFiles] = useState([]);
	return h("div", null,
		h(QuantityStepper, {label: "Tort", value: qty, onChange: setQty, step: "0.25", max: "2", unit: "kg", decrease: "Kamaytirish", increase: "Ko‘paytirish"}),
		h("p", {"data-qty": qty}),
		h(VariantPicker, {unavailable: "tugagan", selected: sel, onChange: (n, v) => setSel({...sel, [n]: v}),
			options: [{name: "size", label: "O‘lcham", values: [
				{value: "S", label: "S", available: true},
				{value: "M", label: "M", available: true},
				{value: "L", label: "L", available: false},
				{value: "XL", label: "XL", available: true}]}]}),
		h("p", {"data-size": sel.size}),
		h(PriceBreakdown, {totalLabel: "Jami", total: m("24950000"), lines: [
			{label: "Tort", amount: m("22500000")},
			{label: "Bezak", amount: m("3000000"), sign: "+"},
			{label: "Bo‘sh", amount: m("0"), sign: "-"},
			{label: "Chegirma", amount: m("2550000"), sign: "-"}],
			split: [{label: "Avans", amount: m("12475000")}]}),
		h(MediaUploader, {label: "Rasm", dropText: "", hint: "JPG", items: files.map((f, i) => ({key: String(i), name: f.name, text: f.type, error: f.type === "image/heic", retry: f.type === "image/heic"})),
			onFiles: (f) => setFiles([...files, ...f]), onRetry: () => setFiles([]), onRemove: (key) => setFiles(files.filter((_, i) => String(i) !== key)),
			removeLabel: (n) => "Remove " + n, retryLabel: (n) => "Retry " + n}),
		h(ReservationTimer, {expiresAt: new Date(Date.now() + 1500).toISOString(),
			title: "Band", text: "To‘lang", expiredTitle: "Bron tugadi", expiredText: "Yangilang",
			refresh: "Yangilash", onRefresh: () => {}}));
}
createRoot(document.querySelector("#root")).render(h(App));
</script>`;
		const body = await server.transformIndexHtml("/kit.html", fixture);
		await page.route("**/kit.html", (route) =>
			route.fulfill({ contentType: "text/html", body }),
		);
		await page.goto(`${server.resolvedUrls?.local[0]}kit.html`);

		const more = page.getByRole("button", { name: "Ko‘paytirish" });
		await more.click();
		await expect(page.locator("[data-qty]")).toHaveAttribute("data-qty", "2");
		await expect(more).toBeDisabled();
		await expect(page.getByLabel("Tort")).toHaveValue("2");
		await page.getByRole("button", { name: "Kamaytirish" }).click();
		await expect(page.locator("[data-qty]")).toHaveAttribute(
			"data-qty",
			"1.75",
		);

		await expect(
			page.getByRole("radio", { name: "L, tugagan" }),
		).toBeDisabled();
		await page.getByRole("radio", { name: "M" }).focus();
		await page.keyboard.press("ArrowRight");
		await expect(page.locator("[data-size]")).toHaveAttribute(
			"data-size",
			"XL",
		);
		await page.getByText("S", { exact: true }).click();
		await expect(page.locator("[data-size]")).toHaveAttribute("data-size", "S");

		const lines = page.locator("dl").first().locator("dt");
		await expect(lines).toHaveText(["Tort", "Bezak", "Chegirma", "Jami"]);
		await expect(page.locator("dl").first()).toContainText(
			`\u221225${NBSP}500${NBSP}so‘m`,
		);

		const file = (name: string, mimeType: string) => ({
			name,
			mimeType,
			buffer: Buffer.alloc(1),
		});
		const chooser = page.waitForEvent("filechooser");
		await page.getByRole("button", { name: "Rasm" }).click();
		await (await chooser).setFiles([
			file("photo.heic", "image/heic"),
			file("photo.png", "image/png"),
		]);
		await expect(page.getByRole("alert").first()).toHaveText("image/heic");
		await expect(page.getByRole("button", { name: /^Retry/ })).toHaveCount(1);
		await page.getByRole("button", { name: "Remove photo.png" }).click();
		await expect(page.getByText("photo.png")).toHaveCount(0);
		await expect(page.getByRole("button", { name: "Rasm" })).toBeFocused();
		await page.getByRole("button", { name: "Retry photo.heic" }).click();
		await expect(page.getByText("photo.heic")).toHaveCount(0);

		await expect(page.getByText("Bron tugadi")).toBeVisible({ timeout: 5000 });
		await expect(page.getByRole("button", { name: "Yangilash" })).toBeVisible();
	} finally {
		await server.close();
	}
});

test("form schema mirrors field constraints", async () => {
	const { formSchema, ruMessages } = await import("../packages/ui/form-schema");
	const schema = formSchema(
		[
			{
				name: "title",
				label: "t",
				kind: "text",
				required: true,
				min: 2,
				max: 6,
			},
			{ name: "count", label: "c", kind: "number", min: 1, max: 4 },
			{ name: "price", label: "p", kind: "money", required: true },
			{ name: "agree", label: "a", kind: "checkbox", required: true },
		],
		ruMessages,
	);
	const issues = (value: object) =>
		Object.fromEntries(
			(schema.safeParse(value).error?.issues ?? []).map((i) => [
				i.path[0],
				i.message,
			]),
		);
	expect(issues({ title: " ", count: "", price: "", agree: false })).toEqual({
		title: "Обязательное поле",
		price: "Обязательное поле",
		agree: "Обязательное поле",
	});
	expect(
		issues({ title: "A", count: "9", price: "1.234", agree: true }),
	).toEqual({
		title: "Минимум 2 символов",
		count: "Не больше 4",
		price: "Неверный формат",
	});
	expect(
		issues({ title: "Atlas", count: "2", price: "125000,25", agree: true }),
	).toEqual({});
});

test("dynamic form shows errors next to fields", async ({ page }) => {
	const { createServer } = await import("vite");
	const server = await createServer({
		configFile: false,
		// Specs run at the same time and must not share the dependency cache.
		cacheDir: "node_modules/.vite-ui-kit",
		server: { host: "127.0.0.1", port: 0 },
	});
	try {
		await server.listen();
		const fixture = `
<div id="root"></div><script type="module">
import {createElement as h} from "react";
import {createRoot} from "react-dom/client";
import {DynamicForm} from "/packages/ui/components.tsx";
createRoot(document.querySelector("#root")).render(h(DynamicForm, {
	fields: [{name: "name", label: "Nomi", kind: "text", required: true, min: 2}],
	onSubmit: (data) => document.body.dataset.result = String(data.get("name")),
}, h("button", null, "Save")));
</script>`;
		const body = await server.transformIndexHtml("/form-errors.html", fixture);
		await page.route("**/form-errors.html", (route) =>
			route.fulfill({ contentType: "text/html", body }),
		);
		await page.goto(`${server.resolvedUrls?.local[0]}form-errors.html`);
		const name = page.getByLabel("Nomi");
		await page.getByRole("button", { name: "Save" }).click();
		await expect(name).toBeFocused();
		await expect(name).toHaveAttribute("aria-invalid", "true");
		await expect(name).toHaveAccessibleDescription("Majburiy maydon");
		await name.fill("A");
		await expect(name).toHaveAccessibleDescription("Kamida 2 belgi");
		await name.fill("Atlas");
		await expect(name).not.toHaveAttribute("aria-invalid");
		await page.getByRole("button", { name: "Save" }).click();
		await expect(page.locator("body")).toHaveAttribute("data-result", "Atlas");
	} finally {
		await server.close();
	}
});
