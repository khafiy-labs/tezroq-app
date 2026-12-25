import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

type Value = string | Record<string, string>;
const tokens: {
	color: {
		themes: { id: string }[];
		tokens: { name: string; value: Value }[];
	};
} = JSON.parse(readFileSync("packages/design-tokens/tokens.json", "utf8"));

const byName = new Map(tokens.color.tokens.map((t) => [t.name, t.value]));
const first = tokens.color.themes[0].id;
function hex(name: string, theme: string): string {
	const value = byName.get(name);
	if (value === undefined) throw new Error(`Unknown token ${name}`);
	const raw =
		typeof value === "string" ? value : (value[theme] ?? value[first]);
	const alias = /^\{(.+)\}$/.exec(raw);
	return alias ? hex(alias[1], theme) : raw;
}
function luminance(color: string) {
	const [r, g, b] = [1, 3, 5].map((i) => {
		const c = Number.parseInt(color.slice(i, i + 2), 16) / 255;
		return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string) {
	const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
	return (hi + 0.05) / (lo + 0.05);
}

test("tokens.css is generated from tokens.json", () => {
	execFileSync(process.execPath, [
		"packages/design-tokens/build.mjs",
		"--check",
	]);
});

const pairs: [string, string, number][] = [
	["ink", "canvas", 4.5],
	["ink", "panel", 4.5],
	["ink", "panel-raised", 4.5],
	["muted", "canvas", 4.5],
	["muted", "panel", 4.5],
	["muted", "panel-sunken", 4.5],
	["muted", "neutral-soft", 4.5],
	["link", "panel", 4.5],
	["link", "accent-soft", 4.5],
	["on-accent", "accent", 4.5],
	["on-accent", "accent-hover", 4.5],
	["on-accent", "accent-active", 4.5],
	["on-disabled", "disabled", 4.5],
	["on-danger", "danger", 4.5],
	["success", "success-soft", 4.5],
	["warning", "warning-soft", 4.5],
	["danger", "danger-soft", 4.5],
	["info", "info-soft", 4.5],
	["border", "panel", 3],
	["focus", "panel", 3],
	["focus", "canvas", 3],
];
for (const { id } of tokens.color.themes)
	test(`text pairs meet WCAG AA in ${id}`, () => {
		for (const [text, ground, need] of pairs)
			expect(
				contrast(hex(text, id), hex(ground, id)),
				`${text} on ${ground}`,
			).toBeGreaterThanOrEqual(need);
	});

test("built admin applies tokens in both themes", async ({ page }) => {
	await page.route("https://admin.test/**", (route) => {
		const path = new URL(route.request().url()).pathname;
		if (path === "/api/v1/stores")
			return route.fulfill({
				json: {
					stores: [
						{
							store_id: "a",
							organization_id: "org-a",
							name: "A",
							active: true,
						},
					],
				},
			});
		if (path.startsWith("/api/"))
			return route.fulfill({ json: { items: [], next_cursor: "" } });
		return route.fulfill({
			path: `apps/admin/dist${path.startsWith("/assets/") ? path : "/index.html"}`,
		});
	});
	await page.goto("https://admin.test/products");
	const accent = () =>
		page.evaluate(() =>
			getComputedStyle(document.documentElement)
				.getPropertyValue("--accent")
				.trim()
				.toLowerCase(),
		);
	expect(await accent()).toBe("#3415c9");
	await expect(page).toHaveTitle(/Selgo/);
	await page.evaluate(() => {
		document.documentElement.dataset.theme = "dark";
	});
	expect(await accent()).toBe(hex("accent", "dark"));
	const fills = await page.evaluate(() =>
		["", "-hover", "-active"].map((state) =>
			getComputedStyle(document.documentElement)
				.getPropertyValue(`--button-primary${state}`)
				.trim(),
		),
	);
	for (const fill of fills)
		expect(contrast(fill, hex("on-accent", "dark"))).toBeGreaterThanOrEqual(
			4.5,
		);
	await expect(page.locator("html")).toHaveCSS("scrollbar-width", "none");
	await expect(page.locator("nav > div").first()).toHaveCSS(
		"scrollbar-width",
		"none",
	);
});

for (const app of ["admin", "storefront"]) {
	test(
		app + " loads brand fonts locally for Uzbek and Russian",
		async ({ page }) => {
			const origin = "https://" + app + ".test";
			await page.route("**/*", (route) => {
				const url = new URL(route.request().url());
				if (url.origin !== origin) return route.abort();
				if (app === "admin" && url.pathname === "/api/v1/stores")
					return route.fulfill({
						json: {
							stores: [
								{
									store_id: "a",
									organization_id: "org-a",
									name: "A",
									active: true,
								},
							],
						},
					});
				if (app === "admin" && url.pathname.startsWith("/api/"))
					return route.fulfill({
						json: {
							items: [],
							orders: true,
							finance: false,
							stock: false,
							actions: {},
						},
					});
				return route.fulfill({
					path:
						"apps/" +
						app +
						"/dist" +
						(url.pathname.startsWith("/assets/")
							? url.pathname
							: "/index.html"),
				});
			});
			await page.goto(origin);
			const dashboard = app === "admin";
			await expect(
				dashboard
					? page.getByRole("heading", { level: 1 })
					: page.locator("main h1"),
			).toHaveCSS("font-family", dashboard ? /^Inter,/ : /Days One/);
			await expect(page.locator("body")).toHaveCSS(
				"font-family",
				dashboard ? /^Inter,/ : /Onest Variable/,
			);
			const loaded = await page.evaluate(async (isDashboard) => {
				const fonts = isDashboard
					? ['650 24px "Inter"', '470 16px "Inter"']
					: ['400 24px "Days One"', '600 16px "Onest Variable"'];
				return Promise.all(
					fonts.flatMap((font) =>
						["O‘zbekcha", "Русский"].map(
							async (text) => (await document.fonts.load(font, text)).length,
						),
					),
				);
			}, dashboard);
			for (const count of loaded) expect(count).toBeGreaterThan(0);
			expect(await page.locator('link[href*="fonts.googleapis"]').count()).toBe(
				0,
			);
		},
	);
}
