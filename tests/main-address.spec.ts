// The main address of the site for a person in a browser, in both layouts of a
// deployment. docs/login.md has the layouts.
import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { build } from "vite";
import {
	draft,
	fresh,
	heading,
	job,
	origin,
	type Server,
	serve,
} from "./opening-api";
import { pickup, sells } from "./options-mock";
import { overflow, shot } from "./product-api";
import { mockTelegram } from "./telegram-mock";

const underAdmin = "node_modules/.admin-main";
test.beforeAll(async () => {
	await build({
		root: "apps/admin",
		configFile: "apps/admin/vite.config.mts",
		base: "/admin/",
		logLevel: "warn",
		build: { outDir: `../../${underAdmin}`, emptyOutDir: true },
	});
});

type Layout = { name: string; panel: string; shop: string };
const layouts: Layout[] = [
	{ name: "panel at the root", panel: "/", shop: "/app/" },
	{ name: "Mini App at the root", panel: "/admin/", shop: "/" },
];
const goods = {
	id: "11111111-2222-3333-4444-555555555555",
	name: "Futbolka",
	price: { amount_minor: "24900000", currency: "UZS" },
	variants: [],
};
const loginPage = (panel: string) =>
	`<!doctype html><html lang="uz"><meta charset="utf-8"><main><p role="status"></p><button type="button">Kirish · Войти</button><a hidden href="${panel}">Boshqaruv panelini ochish</a></main><script>${readFileSync("internal/platform/login/page.js", "utf8")}</script></html>`;

/** One browser of one account. `active` is the session cookie, so all tabs share it. */
type Visit = {
	layout: Layout;
	state: Server;
	active: boolean;
	/** Buyer requests of the Mini App. */
	shop: string[];
	accepted: unknown[];
};
const visit = (layout: Layout, change: Partial<Visit> = {}): Visit => ({
	layout,
	state: fresh(),
	active: false,
	shop: [],
	accepted: [],
	...change,
});

async function open(page: Page, v: Visit, path = "/") {
	const { panel, shop } = v.layout;
	await page.route("https://telegram.org/**", (route) =>
		route.fulfill({ contentType: "text/javascript", body: "" }),
	);
	await serve(page, v.state);
	await page.route(`${origin}/**`, (route) => {
		const { pathname } = new URL(route.request().url());
		if (pathname === "/login")
			return route.fulfill({
				contentType: "text/html",
				body: loginPage(panel),
			});
		if (!pathname.startsWith("/api/")) {
			const inShop =
				pathname.startsWith(shop) && !pathname.startsWith("/admin");
			const [base, dist] =
				shop === "/"
					? inShop
						? ["/", "apps/storefront/dist"]
						: ["/admin/", underAdmin]
					: inShop
						? ["/app/", "apps/storefront/dist-app"]
						: ["/", "apps/admin/dist"];
			const file = pathname.startsWith(`${base}assets/`)
				? pathname.slice(base.length)
				: "index.html";
			return route.fulfill({ path: `${dist}/${file}` });
		}
		const name = pathname.slice("/api/v1/".length);
		if (name.startsWith("shop")) {
			v.shop.push(name);
			if (name === "shop-bots/77")
				return route.fulfill({ json: { slug: "atlas" } });
			if (name === "shop/atlas")
				return route.fulfill({
					json: { name: "Atlas", open: true, ...sells(pickup) },
				});
			return route.fulfill({
				json: name.endsWith(goods.id) ? goods : { items: [goods] },
			});
		}
		if (name === "auth/providers")
			return route.fulfill({
				json: { providers: ["google", "telegram"], linked: [] },
			});
		if (/^auth\/(google|telegram)\/start$/.test(name)) {
			v.active = true;
			// The provider and the callback of the API end on this page.
			return route.fulfill({ json: { url: `${origin}${panel}sign-in` } });
		}
		if (name === "auth/email/request") return route.fulfill({ status: 202 });
		if (name === "auth/email/verify") {
			const ok = route.request().postDataJSON().token === "letter";
			v.active ||= ok;
			return route.fulfill({ status: ok ? 204 : 401 });
		}
		if (name.startsWith("auth/")) return route.fulfill({ status: 204 });
		if (!v.active) return route.fulfill({ status: 401 });
		if (name === "invitations/accept") {
			v.accepted.push(route.request().postDataJSON());
			return route.fulfill({ json: { role: "seller" } });
		}
		return route.fallback();
	});
	await page.goto(origin + path);
}
const start = (page: Page) =>
	page.getByRole("main").getByRole("link", { name: "Do‘kon ochish" }).first();
const login = (page: Page) =>
	page.getByRole("banner").getByRole("link", { name: "Kirish" });
const provider = (page: Page, name: string) =>
	page.getByRole("button", { name: `${name} orqali kirish` });
const landing = (page: Page) =>
	expect(heading(page)).toHaveText("Do‘koningiz endi Telegramda");
const panelHome = async (page: Page, v: Visit) => {
	await expect(page).toHaveURL(origin + v.layout.panel);
	await expect(page.getByText("E’tibor talab qiladi")).toBeVisible();
};

for (const layout of layouts)
	test.describe(layout.name, () => {
		const at = (page: Page, path: string) =>
			expect(page).toHaveURL(origin + layout.panel + path);

		for (const width of [320, 360, 1440])
			test(`the main address has both ways at ${width}`, async ({ page }) => {
				await page.setViewportSize({ width, height: 800 });
				const v = visit(layout);
				await open(page, v);
				await landing(page);
				await at(page, "");
				await expect(start(page)).toBeInViewport();
				await expect(login(page)).toBeInViewport();
				await expect(
					page.getByText("Birinchi kirishda hisob o‘zi ochiladi"),
				).toBeVisible();
				expect(await overflow(page)).toBe(0);
				await shot(page, `main-uz-light-${width}`);
				await page.getByRole("button", { name: "Русский" }).first().click();
				await page.getByRole("button", { name: "Тёмный режим" }).click();
				await expect(page.locator("html")).toHaveAttribute(
					"data-theme",
					"dark",
				);
				await expect(
					page.getByText("Аккаунт создаётся при первом входе"),
				).toBeVisible();
				expect(await overflow(page)).toBe(0);
				await page.evaluate(() =>
					Promise.all(document.getAnimations().map((a) => a.finished)),
				);
				await expect(
					page.getByRole("banner").getByRole("link", { name: "Войти" }),
				).toHaveCSS("color", "rgb(236, 238, 241)");
				await shot(page, `main-ru-dark-${width}`);
				await page
					.getByRole("banner")
					.getByRole("link", { name: "Войти" })
					.click();
				await at(page, "sign-in");
				await expect(page.locator("html")).toHaveAttribute(
					"data-theme",
					"dark",
				);
				expect(v.shop).toEqual([]);
				expect(v.state.errors).toEqual([]);
			});

		for (const name of ["Google", "Telegram"])
			test(`${name} returns to the step of the flow`, async ({ page }) => {
				const v = visit(layout);
				await open(page, v);
				await start(page).click();
				await at(page, "sign-in");
				await provider(page, name).click();
				await at(page, "open");
				await expect(page.getByLabel("Do‘kon nomi")).toBeVisible();

				// The same person comes back later, with a store that is not ready.
				Object.assign(v, { active: false, state: draft("sales") });
				await open(page, v);
				await start(page).click();
				await provider(page, name).click();
				await at(page, "open/sales");
			});

		test("the email link returns to the step in both tabs", async ({
			page,
			context,
		}) => {
			const v = visit(layout, { state: draft("product") });
			await open(page, v);
			await start(page).click();
			await page.getByLabel("Email").fill("new@example.org");
			await page.getByRole("button", { name: "Havola olish" }).click();
			await expect(page.getByRole("status")).toContainText("new@example.org");

			const letter = await context.newPage();
			await open(letter, v, "/login#letter");
			// The link works after a press of the button only, so a mail scanner cannot use it.
			expect(v.active).toBe(false);
			await letter.getByRole("button", { name: "Kirish" }).click();
			await letter
				.getByRole("link", { name: "Boshqaruv panelini ochish" })
				.click();
			await expect(letter).toHaveURL(`${origin}${layout.panel}open/product`);

			await page.evaluate(() => window.dispatchEvent(new Event("focus")));
			await at(page, "open/product");
		});

		test("a used email link offers the panel, which asks for a new login", async ({
			page,
		}) => {
			await open(page, visit(layout), "/login#old");
			await page.getByRole("button", { name: "Kirish" }).click();
			await expect(page.getByRole("status")).toContainText(
				"Kirish sahifasida yangisini oling",
			);
			await page
				.getByRole("link", { name: "Boshqaruv panelini ochish" })
				.click();
			await landing(page);
		});

		test("a person with a session goes on without a login", async ({
			page,
		}) => {
			const visited: string[] = [];
			page.on("framenavigated", (frame) => visited.push(frame.url()));
			const v = visit(layout, { active: true, state: draft("telegram") });
			await open(page, v);
			await at(page, "open/telegram");
			v.state.launched = true;
			await page.goto(origin);
			await panelHome(page, v);
			expect(visited.filter((url) => /sign-in/.test(url))).toEqual([]);
			await page.goto(`${origin}${layout.panel}sign-in`);
			await panelHome(page, v);
		});

		test("the page finds a login of another tab", async ({ page }) => {
			const v = visit(layout, { state: draft("sales") });
			await open(page, v);
			await landing(page);
			v.active = true;
			await page.evaluate(() => window.dispatchEvent(new Event("focus")));
			await at(page, "open/sales");
		});

		test("an employee selects the job or an own store", async ({ page }) => {
			const v = visit(layout, {
				state: { ...fresh(), jobs: [job({ permissions: ["order.read"] })] },
			});
			await open(page, v);
			await start(page).click();
			await at(page, "sign-in");
			// The person changes the mind, so the login must not open the new store.
			await page.goto(origin);
			await login(page).click();
			await provider(page, "Google").click();
			await at(page, "");
			await expect(page.getByRole("banner")).toContainText("Bahor");

			v.active = false;
			await page.goto(origin);
			await start(page).click();
			await provider(page, "Google").click();
			await at(page, "open");
			await expect(page.getByLabel("Do‘kon nomi")).toBeVisible();
		});

		test("an invitation keeps its token during the login", async ({ page }) => {
			const token = "t".repeat(43);
			const v = visit(layout);
			await open(page, v, `${layout.panel}invite#${token}`);
			await at(page, "sign-in");
			await provider(page, "Telegram").click();
			await page.getByRole("button", { name: "Taklifni qabul qilish" }).click();
			await expect.poll(() => v.accepted).toEqual([{ token }]);
		});

		test("the login opens no foreign address", async ({ page }) => {
			const v = visit(layout, {
				state: { ...draft("launch"), launched: true },
			});
			const left: string[] = [];
			page.on("request", (request) => {
				const url = new URL(request.url());
				if (/evil/.test(url.host)) left.push(url.href);
			});
			await open(
				page,
				v,
				`${layout.panel}sign-in?next=//evil.example&return=https://evil.example#https://evil.example`,
			);
			await provider(page, "Google").click();
			await panelHome(page, v);
			for (const address of [
				"//evil.example",
				"///evil.example",
				"/\\evil.example",
				"/\\\\evil.example",
				"\\\\evil.example",
				"/\t/evil.example",
				"/%2Fevil.example",
				"/%2F%2Fevil.example",
				"/%5Cevil.example",
				"%2F%2Fevil.example",
				"/%E0%A4%A",
				"https://evil.example",
				"https:evil.example",
				"https://admin.test@evil.example",
				"javascript:alert(1)",
				"java\nscript:alert(1)",
				"data:text/html,evil",
				`${layout.panel}/evil.example`,
				`${layout.panel}%2Fevil.example`,
				`${layout.panel}\\evil.example`,
				`${layout.panel}sign-in`,
			]) {
				v.active = false;
				await page.goto(`${origin}${layout.panel}sign-in`);
				await page.evaluate(
					(value) => sessionStorage.setItem("tezroq:return", value),
					address,
				);
				await provider(page, "Google").click();
				await panelHome(page, v);
			}
			// A page of the panel still opens, with its query and hash.
			v.active = false;
			await page.goto(`${origin}${layout.panel}orders?status=new#top`);
			await provider(page, "Google").click();
			await at(page, "orders?status=new#top");
			expect(left).toEqual([]);
			expect(v.state.errors).toEqual([]);
		});

		test("Telegram still opens the store and the product", async ({ page }) => {
			await page.addInitScript(mockTelegram, { scheme: "light" });
			const v = visit(layout);
			for (const path of [
				"/?startapp=atlas",
				"/?tgWebAppStartParam=atlas",
				"/?bot=77",
				`/#tgWebAppData=${encodeURIComponent("start_param=atlas&hash=x")}`,
			]) {
				await page.evaluate(() => sessionStorage.clear()).catch(() => {});
				await open(page, v, path);
				await expect(
					page.getByRole("link", { name: /Futbolka/ }),
				).toBeVisible();
				expect(new URL(page.url()).pathname).toBe(layout.shop);
			}
			await page.goto(`${origin}/?startapp=atlas_${goods.id}`);
			await expect(heading(page)).toHaveText("Futbolka");
			expect(v.shop).toContain(`shop/atlas/products/${goods.id}`);
		});

		test("a buyer link in a browser still names Telegram", async ({ page }) => {
			const v = visit(layout);
			await open(page, v, "/?startapp=atlas");
			for (const path of [
				"/?startapp=atlas",
				`/?startapp=atlas_${goods.id}`,
				"/?bot=77",
				`${layout.shop}cart`,
			]) {
				await page.goto(origin + path);
				await expect(heading(page)).toHaveText("Sahifa topilmadi");
			}
			expect(v.shop).toEqual([]);
			// The earlier link of a store does not hide the main address.
			await page.goto(origin);
			await landing(page);
		});
	});

test("the Mini App at the root opens without a start parameter", async ({
	page,
}) => {
	await page.addInitScript(mockTelegram, { scheme: "light" });
	await open(page, visit(layouts[1]));
	await expect(page.getByText("Do‘kon havolasini oching")).toBeVisible();
	await expect(page).toHaveURL(`${origin}/`);
});
