import { expect, test, type Page } from "@playwright/test";
import {
	all,
	black,
	button,
	field,
	men,
	openSettings,
	origin,
	overflow,
	serve,
	shirt,
	shirts,
	shot,
	variant,
	type Product,
} from "./product-api";

type Options = Parameters<typeof serve>[1];
const nameField = (page: Page) =>
	page.getByRole("textbox", { name: "Nomi", exact: true });
const uploader = [...all, "media.write", "product.cost_read"];
const cost = { amount_minor: "11200000", currency: "UZS" };
const images = ["media-a", "media-b"].map((media_id) => ({
	id: `link-${media_id}`,
	media_id,
	version: "1",
}));
/** Three colors and four sizes without "Oq XL" and "Ko‘k S". */
const ten = ["Qora", "Oq", "Ko‘k"].flatMap((color) =>
	["S", "M", "L", "XL"]
		.filter((size) => !["Oq XL", "Ko‘k S"].includes(`${color} ${size}`))
		.map((size) =>
			variant(`${color}-${size}`, {
				sku: `KOY-014-${color.slice(0, 3).toUpperCase().replace("‘", "")}-${size}`,
				barcode: null,
				combination: ["O‘lcham", size, "Rang", color],
			}),
		),
);
const draft = (change: Partial<Product> = {}) =>
	shirt({ status: "draft", images, ...change });

async function serveAll(page: Page, options: Options = {}) {
	return serve(page, { permissions: uploader, ...options });
}
async function openNew(page: Page) {
	await page.goto(`${origin}/products/new`);
	await expect(nameField(page)).toBeVisible();
	await expect(page.getByLabel("Kategoriya")).toContainText("tanlang");
}
async function openShirt(page: Page, options: Options = {}) {
	const server = await serveAll(page, {
		products: [shirt({ images })],
		cost,
		stock: { plain: { "wh-1": "24" } },
		...options,
	});
	await page.goto(`${origin}/products/shirt`);
	await expect(nameField(page)).toHaveValue(/ko‘ylak/);
	await expect(page.getByLabel("Kategoriya")).toHaveValue("cat-1");
	return server;
}
async function fill(page: Page) {
	await nameField(page).fill("Paxta ko‘ylak");
	await page.getByLabel("Kategoriya").selectOption("cat-1");
	await page.getByLabel("Sotuv narxi").fill("189 000");
}
async function fillRest(page: Page) {
	await page.getByLabel("Boshlang‘ich qoldiq").fill("24");
	await page
		.locator("input[type=file]")
		.setInputFiles([picture("old.jpg"), picture("orqa.jpg")]);
	await expect(page.getByText(/^Tayyor, /)).toHaveCount(2);
}
async function addValues(page: Page, at: number, name: string, values: string) {
	await page.getByLabel("Xususiyat nomi").nth(at).fill(name);
	await button(
		page,
		name === "Rang"
			? "Rang qo‘shish"
			: name === "O‘lcham"
				? "O‘lcham qo‘shish"
				: `${name}: yangisini qo‘shish`,
	).click();
	await page.keyboard.type(values);
	await page.keyboard.press("Enter");
	await page.keyboard.press("Escape");
}
async function variants(page: Page, attributes: [string, string][]) {
	await page.getByRole("switch", { name: "Variantlar" }).check();
	for (const [i, [name, values]] of attributes.entries()) {
		if (i) await button(page, "Yana xususiyat qo‘shish").click();
		await addValues(page, i, name, values);
	}
}
async function threeByFour(page: Page) {
	await variants(page, [
		["Rang", "Qora,Oq,Ko‘k"],
		["O‘lcham", "S,M,L,XL"],
	]);
	await page.getByRole("switch", { name: "Oq XL" }).uncheck();
	await page.getByRole("switch", { name: "Ko‘k S" }).uncheck();
}
async function choose(page: Page, name: string) {
	await button(page, "Boshqa amallar").click();
	await page.getByRole("menuitem", { name }).click();
}
/** A request that has no answer during the test. */
const never = () => new Promise<undefined>(() => {});
/** It has the shape of a card, so it needs no cut. */
const picture = (name: string, mimeType = "image/jpeg") => ({
	name,
	mimeType,
	buffer: Buffer.from(
		"iVBORw0KGgoAAAANSUhEUgAAAAQAAAAFCAIAAADtz9qMAAAAEElEQVR42mOYluIGRwxkcAAzLhkB6+9juQAAAABJRU5ErkJggg==",
		"base64",
	),
});

/** Every file of docs/design/mahsulot and the way to its state. */
const screens: Record<
	string,
	{ width?: number; open: (page: Page) => Promise<unknown> }
> = {
	Main: {
		width: 1440,
		open: async (page) => {
			await serveAll(page);
			await openNew(page);
			await fill(page);
			await threeByFour(page);
		},
	},
	"D-Tahrirlash": {
		width: 1440,
		open: (page) =>
			openShirt(page, {
				products: [shirt({ images, variants: ten })],
				stock: Object.fromEntries(ten.map(({ id }) => [id, { "wh-1": "6" }])),
			}),
	},
	"T3-Planshet": {
		width: 768,
		open: async (page) => {
			await serveAll(page);
			await openNew(page);
			await fill(page);
			await threeByFour(page);
		},
	},
	"M1-Yangi": {
		open: async (page) => {
			await serveAll(page);
			await openNew(page);
		},
	},
	"M2-Oddiy": {
		open: async (page) => {
			await serveAll(page);
			await openNew(page);
			await fill(page);
			await fillRest(page);
		},
	},
	"M3-Variantli": {
		open: async (page) => {
			await serveAll(page);
			await openNew(page);
			await fill(page);
			await threeByFour(page);
			await page.getByRole("button", { name: /^Qora S .*so‘m/ }).click();
		},
	},
	"M4-Tort": {
		open: async (page) => {
			await serveAll(page);
			await openNew(page);
			await fill(page);
			await nameField(page).fill("Shokoladli tort");
			await button(page, "kg").click();
			await page.getByLabel("Boshlang‘ich qoldiq").fill("3,5");
			await button(page, "Qo‘shimcha qo‘shish").click();
			await page.getByLabel("Qo‘shimcha nomi").fill("Yozuvli bezak");
			await page.getByLabel("Qo‘shimcha narxi").fill("25 000");
		},
	},
	"M5-Tahrirlash": { open: (page) => openShirt(page) },
	"V1-Bir": {
		open: async (page) => {
			await serveAll(page);
			await openNew(page);
			await fill(page);
			await variants(page, [["O‘lcham", "S,M,L,XL"]]);
			await page.getByRole("switch", { name: "XL" }).uncheck();
		},
	},
	"V2-Uch": {
		open: async (page) => {
			await serveAll(page);
			await openNew(page);
			await fill(page);
			await variants(page, [
				["Rang", "Qora,Oq"],
				["O‘lcham", "S,M"],
				["Yeng", "Kalta yeng,Uzun yeng"],
			]);
			await page.getByRole("switch", { name: "Oq, M, Uzun yeng" }).uncheck();
		},
	},
	"S1-Kategoriya": {
		open: async (page) => {
			await serveAll(page, { categories: [] });
			await page.goto(`${origin}/products/new`);
			await button(page, "Kategoriya yaratish").click();
			await expect(page.getByRole("dialog")).toBeVisible();
		},
	},
	"S2-Rasmlar": {
		open: async (page) => {
			await serveAll(page, {
				after: ({ path }) =>
					path === "media/media-2/complete" ? never() : undefined,
				before: ({ path }) =>
					path === "media/media-3/complete"
						? { status: 0, code: "" }
						: undefined,
			});
			await openNew(page);
			await page
				.locator("input[type=file]")
				.setInputFiles([
					picture("old.jpg"),
					picture("orqa.jpg"),
					picture("yorliq.png", "image/png"),
					picture("katalog.pdf", "application/pdf"),
				]);
			await expect(page.getByText(/Yuklanmadi, internet/)).toBeVisible();
			await expect(page.getByText(/Tayyor, /)).toBeVisible();
		},
	},
	"S3-Xatolar": {
		open: async (page) => {
			await openShirt(page, {
				products: [
					shirt({ images }),
					shirt({ id: "other", variants: [variant("o", { sku: "BAND" })] }),
				],
			});
			await openSettings(page);
			await field(page, "Mahsulot kodi").fill("BAND");
			await button(page, "O‘zgarishlarni saqlash").click();
			await expect(field(page, "Mahsulot kodi")).toBeFocused();
			await nameField(page).fill("");
			await page.getByLabel("Sotuv narxi").fill("12a");
			await button(page, "O‘zgarishlarni saqlash").click();
			await expect(nameField(page)).toBeFocused();
		},
	},
	"S4-Yarim": {
		open: async (page) => {
			await openShirt(page, {
				products: [draft({ variants: black({ price_minor: null }) })],
				before: ({ method, path }) =>
					method === "PATCH" && /variants\/(L|XL)$/.test(path)
						? { status: 500, code: "CATALOG_FAILED" }
						: undefined,
			});
			await page.getByLabel("Umumiy narx").fill("189 000");
			await button(page, "Qoralama saqlash").click();
			await expect(page.getByRole("alert")).toBeFocused();
		},
	},
	"S5-Toqnashuv": {
		open: async (page) => {
			const { products } = await openShirt(page);
			await nameField(page).fill("Yangi ko‘ylak");
			products[0].version = 7;
			await button(page, "O‘zgarishlarni saqlash").click();
			await expect(page.getByRole("alertdialog")).toBeVisible();
		},
	},
	"S6-Limit": {
		open: async (page) => {
			await serveAll(page, {
				before: ({ method, path }) =>
					method === "POST" && path === "products"
						? { status: 422, code: "PRODUCT_LIMIT" }
						: undefined,
			});
			await openNew(page);
			await fill(page);
			await button(page, "Qoralama saqlash").click();
			await expect(page.getByRole("alert")).toBeFocused();
		},
	},
	"S7-Saqlanmoqda": {
		open: async (page) => {
			await serveAll(page, {
				after: ({ method, path }) =>
					method === "POST" && path === "products" ? never() : undefined,
			});
			await openNew(page);
			await fill(page);
			await button(page, "Qoralama saqlash").click();
			await expect(button(page, "Saqlanmoqda…")).toBeVisible();
		},
	},
	"S8-Saqlandi": {
		open: async (page) => {
			await serveAll(page);
			await openNew(page);
			await fill(page);
			await button(page, "Sotuvga chiqarish").click();
			await expect(page.getByText("Mahsulot sotuvga chiqarildi")).toBeVisible();
		},
	},
	"P1-Yuklanish": {
		open: async (page) => {
			await serveAll(page, { products: [shirt()] });
			await page.route("**/products/shirt", (route) =>
				route.request().resourceType() === "document"
					? route.fallback()
					: never(),
			);
			await page.goto(`${origin}/products/shirt`);
			await expect(page.getByText("Mahsulot yuklanmoqda")).toBeAttached();
		},
	},
	"P2-Internet": {
		open: async (page) => {
			await openShirt(page);
			await nameField(page).fill("Yangi ko‘ylak");
			await page.context().setOffline(true);
			await expect(page.getByText(/^Internet yo‘q/)).toBeVisible();
		},
	},
	"P3-Topilmadi": {
		open: async (page) => {
			await serveAll(page);
			await page.goto(`${origin}/products/missing`);
			await expect(page.getByText("Topilmadi")).toBeVisible();
		},
	},
	"P4-Ruxsat": {
		open: async (page) => {
			await serveAll(page, { permissions: ["order.read"] });
			await page.goto(`${origin}/products/shirt`);
			await expect(page.getByText("Ruxsatingiz yo‘q")).toBeVisible();
		},
	},
	"P5-Korish": {
		open: async (page) => {
			await serveAll(page, {
				permissions: ["catalog.read", "inventory.read"],
				products: [shirt({ images })],
				stock: { plain: { "wh-1": "24" } },
				categories: [men, shirts],
			});
			await page.goto(`${origin}/products/shirt`);
			await expect(page.getByRole("main")).toContainText("24 dona");
		},
	},
	"D1-Chiqish": {
		open: async (page) => {
			await serveAll(page);
			await openNew(page);
			await fill(page);
			await page
				.getByRole("main")
				.getByRole("link", { name: "Mahsulotlar" })
				.click();
			await expect(page.getByRole("alertdialog")).toBeVisible();
		},
	},
	"D2-Nusxa": {
		open: async (page) => {
			await openShirt(page);
			await choose(page, "Nusxalash");
			await expect(page.getByRole("alertdialog")).toBeVisible();
		},
	},
	"D3-Arxiv": {
		open: async (page) => {
			await openShirt(page);
			await choose(page, "Arxivlash");
		},
	},
	"D4-Ochirish": {
		open: async (page) => {
			await openShirt(page, { products: [draft()] });
			await choose(page, "O‘chirish");
		},
	},
	"T1-Qorongi": {
		open: async (page) => {
			await serveAll(page);
			await openNew(page);
			await fill(page);
			await fillRest(page);
		},
	},
	"T2-Ruscha": {
		width: 360,
		open: async (page) => {
			await serveAll(page);
			await openNew(page);
			await fill(page);
		},
	},
};

/** Visible texts whose contrast with the color behind them is below 4.5:1. */
function lowContrast(page: Page) {
	return page.evaluate(() => {
		const context = document
			.createElement("canvas")
			.getContext("2d", { willReadFrequently: true });
		if (!context) throw new Error("No canvas");
		type Color = [number, number, number, number];
		const cache = new Map<string, Color>();
		const read = (text: string): Color => {
			const known = cache.get(text);
			if (known) return known;
			context.clearRect(0, 0, 1, 1);
			context.fillStyle = text;
			context.fillRect(0, 0, 1, 1);
			const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
			const color: Color = [r, g, b, a / 255];
			cache.set(text, color);
			return color;
		};
		const over = (top: Color, under: Color): Color => {
			const mix = (i: number) => top[i] * top[3] + under[i] * (1 - top[3]);
			return [mix(0), mix(1), mix(2), 1];
		};
		const light = (color: Color) => {
			const [r, g, b] = color.slice(0, 3).map((part) => {
				const c = part / 255;
				return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
			});
			return 0.2126 * r + 0.7152 * g + 0.0722 * b;
		};
		const wrong: string[] = [];
		let checked = 0;
		const check = (node: Element, text: string, pseudo?: string) => {
			const box = node.getBoundingClientRect();
			// A text for screen readers has 1 px.
			if (box.width < 2 || box.height < 2 || !node.checkVisibility()) return;
			const layers: Color[] = [];
			let opacity = 1;
			for (let at: Element | null = node; at; at = at.parentElement) {
				const style = getComputedStyle(at);
				layers.unshift(read(style.backgroundColor));
				opacity *= Number(style.opacity);
			}
			if (!opacity) return;
			const ground = layers.reduce((under, top) => over(top, under), [
				255, 255, 255, 1,
			] as Color);
			const own = read(getComputedStyle(node, pseudo).color);
			// A narrow cell hides its placeholder.
			if (pseudo && !own[3]) return;
			const ink = over([own[0], own[1], own[2], own[3] * opacity], ground);
			const [low, high] = [light(ink), light(ground)].sort((a, b) => a - b);
			const ratio = (high + 0.05) / (low + 0.05);
			checked++;
			if (ratio < 4.5) wrong.push(`${ratio.toFixed(2)} ${text.slice(0, 40)}`);
		};
		for (const node of document.body.querySelectorAll("*")) {
			if (node instanceof HTMLOptionElement) continue;
			if (node instanceof HTMLInputElement) {
				if (["checkbox", "file"].includes(node.type)) continue;
				if (node.value) check(node, node.value);
				else if (node.placeholder)
					check(node, node.placeholder, "::placeholder");
				continue;
			}
			const text = [...node.childNodes]
				.filter((child) => child.nodeType === Node.TEXT_NODE)
				.map((child) => child.textContent?.trim())
				.join("");
			if (text || node instanceof HTMLSelectElement)
				check(node, text || "select");
		}
		if (!checked) wrong.push("no text");
		return wrong;
	});
}

/** Visible texts that do not fit in their place. */
function cutTexts(page: Page) {
	return page.evaluate(() => {
		const context = document.createElement("canvas").getContext("2d");
		if (!context) throw new Error("No canvas");
		const wrong: string[] = [];
		for (const node of document.body.querySelectorAll<HTMLElement>("*")) {
			const box = node.getBoundingClientRect();
			if (box.width < 2 || box.height < 2 || !node.checkVisibility()) continue;
			const style = getComputedStyle(node);
			let text = [...node.childNodes]
				.filter((child) => child.nodeType === Node.TEXT_NODE)
				.map((child) => child.textContent?.trim())
				.join("");
			let cut = false;
			if (
				node instanceof HTMLInputElement ||
				node instanceof HTMLSelectElement
			) {
				text =
					node instanceof HTMLSelectElement
						? (node.selectedOptions[0]?.text ?? "")
						: node.value || node.placeholder;
				context.font = style.font;
				const room =
					node.clientWidth -
					Number.parseFloat(style.paddingLeft) -
					Number.parseFloat(style.paddingRight);
				cut = context.measureText(text).width > room + 1;
			} else if (text)
				cut =
					style.display !== "inline" && node.scrollWidth > node.clientWidth + 1;
			if (!text || node instanceof HTMLOptionElement) continue;
			if (cut || box.left < -1 || box.right > innerWidth + 1)
				wrong.push(text.slice(0, 60));
		}
		return wrong;
	});
}
/** The control can be under a dialog or, on a phone, on the menu page. */
async function russian(page: Page) {
	await page.locator("#app-language").evaluate((node) => {
		(node as HTMLButtonElement).click();
	});
	await expect(page.locator("html")).toHaveAttribute("lang", "ru");
}
const dark = (page: Page, on: boolean) =>
	page.evaluate(
		(theme) => {
			document.documentElement.dataset.theme = theme;
		},
		on ? "dark" : "light",
	);

test.describe.configure({ mode: "parallel" });
for (const [name, { width = 390, open }] of Object.entries(screens))
	test(`${name} is readable in the dark and in Russian at 360`, async ({
		page,
	}) => {
		await page.setViewportSize({ width, height: 844 });
		await open(page);
		expect(await overflow(page)).toBe(0);
		expect(await lowContrast(page)).toEqual([]);
		if (name !== "T1-Qorongi" && name !== "T2-Ruscha") await shot(page, name);
		await dark(page, true);
		expect(await lowContrast(page)).toEqual([]);
		await shot(page, name === "T1-Qorongi" ? name : `${name}-qorongi`);
		await russian(page);
		await dark(page, false);
		await page.setViewportSize({ width: 360, height: 844 });
		expect(await overflow(page)).toBe(0);
		expect(await cutTexts(page)).toEqual([]);
		// No Uzbek text of the form is left.
		for (const part of await page
			.locator("#content, [role=dialog], [role=alertdialog]")
			.all())
			await expect(part).not.toContainText(
				/Mahsulot|saqla|Narx|Qoldiq|Rasm\b|Birlik|Nusxa|Arxiv/i,
			);
		await shot(page, name === "T2-Ruscha" ? name : `${name}-ru`);
		await dark(page, true);
		expect(await lowContrast(page)).toEqual([]);
	});
