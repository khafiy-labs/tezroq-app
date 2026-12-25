import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import { serveMap } from "../packages/ui/map-files";
import { delivery, offered, pickup, sells } from "./options-mock";

// The map file is a small part of Toshkent from OpenStreetMap (docs/maps.md).
// The people, the addresses and the positions are not real. Real phones are a
// separate manual check.
const origin = "https://map.test";
const id = "11111111-2222-3333-4444-555555555555";
const tiles = readFileSync("tests/fixtures/toshkent.pmtiles");
// Two points inside the file.
const here = { lat: 41.311, lng: 69.28 };
const home = { lat: 41.3105, lng: 69.279 };

test.use({
	launchOptions: { args: ["--enable-unsafe-swiftshader"] },
	viewport: { width: 360, height: 740 },
	hasTouch: true,
});

type Device = {
	/** Without a version the page is an ordinary browser. */
	version?: string;
	/** Answers of Telegram: a position, a refusal or nothing at all. */
	gps?: { lat: number; lng: number; accuracy: number } | "denied" | "silent";
	off?: boolean;
};
type Probe = { log: string[]; waiting: ((data: unknown) => void)[] };
async function telegram(page: Page, device: Device) {
	await page.addInitScript(({ version, gps, off }) => {
		const log: string[] = [];
		const waiting: ((data: unknown) => void)[] = [];
		Object.assign(window, { __gps: { log, waiting } });
		const real = navigator.geolocation;
		const ask = real.getCurrentPosition.bind(real);
		real.getCurrentPosition = (...args) => {
			log.push("browser");
			ask(...args);
		};
		real.watchPosition = () => {
			log.push("watch");
			return 0;
		};
		if (!version) return;
		const button = {
			show() {},
			hide() {},
			onClick() {},
			offClick() {},
			setParams() {},
			showProgress() {},
			hideProgress() {},
		};
		const at = version.split(".").map(Number);
		const manager = {
			isInited: false,
			isLocationAvailable: !off,
			isAccessRequested: false,
			isAccessGranted: false,
			init(done?: () => void) {
				log.push("init");
				manager.isInited = true;
				setTimeout(() => done?.());
			},
			getLocation(done: (data: unknown) => void) {
				log.push("ask");
				if (gps === "silent") {
					waiting.push(done);
					return;
				}
				manager.isAccessRequested = true;
				manager.isAccessGranted = gps !== "denied";
				const data =
					typeof gps === "object"
						? {
								latitude: gps.lat,
								longitude: gps.lng,
								horizontal_accuracy: gps.accuracy,
								altitude: 455,
								speed: 3,
								course: 90,
							}
						: null;
				setTimeout(() => done(data));
			},
			openSettings: () => log.push("settings"),
		};
		Object.assign(window, {
			Telegram: {
				WebApp: {
					platform: "android",
					initData: new URLSearchParams({
						auth_date: "1",
						user: '{"id":7001}',
						hash: "proof",
					}).toString(),
					initDataUnsafe: { user: { id: 7001 } },
					colorScheme: "light",
					safeAreaInset: { top: 40, bottom: 20, left: 0, right: 0 },
					isVersionAtLeast: (v: string) => {
						const [a, b] = v.split(".").map(Number);
						return at[0] > a || (at[0] === a && at[1] >= b);
					},
					ready() {},
					expand() {},
					onEvent() {},
					offEvent() {},
					BackButton: button,
					MainButton: button,
					SettingsButton: button,
					...(at[0] >= 8 && { LocationManager: manager }),
				},
			},
		});
	}, device);
}
const gps = (page: Page) =>
	page.evaluate(() => (window as unknown as { __gps: Probe }).__gps.log);

async function allow(context: BrowserContext) {
	await context.grantPermissions(["geolocation"], { origin });
	await context.setGeolocation({
		latitude: here.lat,
		longitude: here.lng,
		accuracy: 20,
	});
}

type Body = {
	delivery?: { address: string; zone: string; location?: Location };
	recipient?: object;
	save?: boolean;
};
type Location = {
	lat: number;
	lng: number;
	source: string;
	accuracy?: number;
	confirmed: boolean;
};
async function shop(
	page: Page,
	device: Device,
	profile: object = {},
	mapTiles = tiles,
) {
	await telegram(page, device);
	const state = {
		orders: [] as Body[],
		/** Everything that the page sent to the API. */
		sent: [] as string[],
		ranges: [] as string[],
		files: [] as string[],
		map: "ok" as "ok" | "lost" | "absent",
	};
	await page.route("**/*", (route) => {
		const request = route.request();
		const url = new URL(request.url());
		if (url.origin !== origin) return route.abort();
		const path = url.pathname;
		if (path.startsWith("/maps/")) {
			const range = request.headers().range ?? "";
			state.ranges.push(range);
			if (state.map === "absent") return route.fulfill({ status: 404 });
			const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(range) ?? [];
			if (state.map === "lost" || !to) return route.abort();
			return route.fulfill({
				status: 206,
				body: mapTiles.subarray(Number(from), Number(to) + 1),
				headers: {
					"Content-Type": "application/octet-stream",
					"Content-Range": `bytes ${Number(from)}-${Math.min(Number(to), mapTiles.length - 1)}/${mapTiles.length}`,
					"Accept-Ranges": "bytes",
				},
			});
		}
		if (!path.startsWith("/api/")) {
			const asset = path.startsWith("/assets/");
			if (asset) state.files.push(path);
			return route.fulfill({
				path: `apps/storefront/dist${asset ? path : "/index.html"}`,
			});
		}
		state.sent.push(url.href + (request.postData() ?? ""));
		if (path.startsWith("/api/v1/auth/")) return route.fulfill({ status: 204 });
		if (path.endsWith(`/products/${id}`))
			return route.fulfill({
				json: {
					id,
					name: "Atlas",
					variants: [
						{ id: "v1", combination: ["size", "XL"], price_minor: "12500000" },
					],
				},
			});
		if (path.endsWith("/products") || path.endsWith("/categories"))
			return route.fulfill({ json: { items: [] } });
		if (path.endsWith("/shop/atlas"))
			return route.fulfill({
				json: {
					name: "Atlas",
					open: true,
					require_name: true,
					require_phone: true,
					...sells(pickup, delivery({ Markaz: "1500000", Sergeli: "2500000" })),
				},
			});
		if (path.endsWith("/me/profile"))
			return route.fulfill({
				json: {
					saved: false,
					name: "Ali",
					phone: "+998901234567",
					phone_verified: false,
					username: "",
					telegram_phone: "",
					can_request_contact: false,
					addresses: [],
					recipients: [],
					...profile,
				},
			});
		if (path.endsWith("/checkout/preview"))
			return route.fulfill({
				json: {
					pricing_revision: "rev",
					merchandise_minor: "12500000",
					delivery_minor: "1500000",
					total_minor: "14000000",
					...offered(request.postDataJSON()),
				},
			});
		if (path.endsWith("/checkout")) {
			state.orders.push(request.postDataJSON());
			return route.fulfill({ status: 201, json: { order_id: id } });
		}
		return route.fulfill({
			json: {
				order_id: id,
				order_number: 1001,
				status: "pending",
				total_minor: "14000000",
				lines: [],
				delivery: true,
				delivery_minor: "1500000",
				advance_minor: "0",
				address: "Mavzu 1",
				location: { status: "confirmed", ...here, source: "manual" },
				history: [],
			},
		});
	});
	return state;
}
const button = (page: Page, name: string | RegExp) =>
	page.getByRole("button", { name, exact: typeof name === "string" });
const address = (page: Page) => page.getByLabel("Yetkazish manzili");
const confirm = (page: Page) => button(page, "Manzilni tasdiqlash");
const locate = (page: Page) => button(page, "Hozirgi joylashuvim");
const marked = (page: Page) => page.getByText("Manzil belgilandi");
const sheet = (page: Page) => page.getByRole("dialog");
const shot = (page: Page, name: string) =>
	page.screenshot({ path: `node_modules/.map-shots/${name}.png` });

async function checkout(page: Page, text = "Mavzu 1") {
	await page.goto(`${origin}/?tgWebAppStartParam=atlas_${id}`);
	await page.getByText("XL").click();
	await page.getByText("Savatchaga qo‘shish").click();
	await page.getByText("Savatchani ochish").click();
	await button(page, "Rasmiylashtirish").click();
	await page.getByLabel("Ismingiz").fill("Ali");
	await page.getByLabel("Telefon").fill("901234567");
	await button(page, "Yetkazish").click();
	await page.getByText("Markaz", { exact: true }).click();
	if (text) await address(page).fill(text);
}
async function openMap(page: Page, name = "Xaritada belgilash") {
	await button(page, name).click();
	await expect(locate(page)).toBeEnabled({ timeout: 15_000 });
}
/** Drags the map. */
async function drag(page: Page, x: number, y: number) {
	const box = await sheet(page).locator("canvas").boundingBox();
	if (!box) throw new Error("no map");
	const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
	await page.mouse.move(from.x, from.y);
	await page.mouse.down();
	await page.mouse.move(from.x + x / 2, from.y + y / 2, { steps: 3 });
	await page.mouse.move(from.x + x, from.y + y, { steps: 3 });
	// Without a pause the map glides on.
	await page.waitForTimeout(200);
	await page.mouse.up();
}
/** The same with a finger. */
async function swipe(page: Page, x: number, y: number) {
	const box = await sheet(page).locator("canvas").boundingBox();
	if (!box) throw new Error("no map");
	const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
	const cdp = await page.context().newCDPSession(page);
	const touch = (type: "touchStart" | "touchMove", part: number) =>
		cdp.send("Input.dispatchTouchEvent", {
			type,
			touchPoints: [{ x: from.x + x * part, y: from.y + y * part }],
		});
	await touch("touchStart", 0);
	for (const part of [0.2, 0.4, 0.6, 0.8, 1]) await touch("touchMove", part);
	await page.waitForTimeout(200);
	await cdp.send("Input.dispatchTouchEvent", {
		type: "touchEnd",
		touchPoints: [],
	});
}
async function zoomIn(page: Page, times: number) {
	for (let i = 0; i < times; i++) {
		await button(page, "Kattalashtirish").click();
		// The next step starts from the reached zoom.
		await page.waitForTimeout(30);
	}
}
async function order(page: Page) {
	await page.getByText(/Davom etish/).click();
	await button(page, "Buyurtma berish").click();
	await expect(page).toHaveURL(`${origin}/status`);
}

test("one position after a tap, corrected by hand and confirmed", async ({
	page,
}) => {
	const errors: string[] = [];
	page.on("pageerror", (e) => errors.push(e.message));
	const state = await shop(page, {
		version: "8.0",
		gps: { ...here, accuracy: 15 },
	});
	await checkout(page);
	const before = state.files.length;
	// The form loads no map code and only the seven bytes that prove the file.
	expect(state.files.filter((f) => f.includes("maplibre"))).toEqual([]);
	await expect.poll(() => state.ranges).toEqual(["bytes=0-6"]);
	await openMap(page);
	expect(state.files.length).toBeGreaterThan(before);
	// Opening the map asks for nothing and chooses nothing.
	expect(await gps(page)).toEqual([]);
	await expect(confirm(page)).toBeDisabled();
	await expect(sheet(page).getByText("© OpenStreetMap")).toBeInViewport({
		ratio: 1,
	});
	const canvas = await sheet(page).locator("canvas").boundingBox();
	expect(canvas?.width).toBe(360);
	expect(canvas?.height).toBeGreaterThan(300);
	await locate(page).click();
	await expect(confirm(page)).toBeEnabled();
	expect(await gps(page)).toEqual(["init", "ask"]);
	await page.waitForTimeout(800);
	await shot(page, "picker-360");
	// A closed sheet writes nothing.
	await sheet(page).getByLabel("Xaritani yopish").click();
	await expect(marked(page)).toHaveCount(0);
	await openMap(page);
	await expect(confirm(page)).toBeDisabled();
	await locate(page).click();
	await expect(confirm(page)).toBeEnabled();
	await drag(page, 60, 0);
	await confirm(page).click();
	await expect(marked(page)).toBeVisible();
	await marked(page).scrollIntoViewIfNeeded();
	await page.mouse.wheel(0, 300);
	await page.waitForTimeout(200);
	await shot(page, "checkout-360");
	// Nothing leaves the page before the order.
	expect(state.sent.join()).not.toMatch(/41\.31|"lat"/);
	// More details at the end of the address keep the point.
	await address(page).fill("Mavzu 1, 5-qavat, 20-xonadon");
	await expect(marked(page)).toBeVisible();
	await order(page);
	const { location } = state.orders[0].delivery ?? {};
	// A moved pin is manual and has no accuracy. Its place is a little to the west.
	expect(Object.keys(location ?? {}).sort()).toEqual([
		"confirmed",
		"lat",
		"lng",
		"source",
	]);
	expect(location).toMatchObject({ source: "manual", confirmed: true });
	expect(location?.lat).toBeCloseTo(here.lat, 4);
	expect(location?.lng).toBeLessThan(here.lng - 0.0001);
	expect(location?.lng).toBeGreaterThan(here.lng - 0.002);
	await expect(page.getByText("Xaritada belgilangan")).toBeVisible();
	expect(
		await page.evaluate(() =>
			JSON.stringify([{ ...sessionStorage }, { ...localStorage }]),
		),
	).not.toMatch(/41\.31|69\.2/);
	expect(errors).toEqual([]);
});

test("a regional Samarqand PMTiles archive shows real street data and confirms the selected point", async ({
	page,
}) => {
	const regional = readFileSync("tests/fixtures/samarkand.pmtiles");
	// Resolve the exact archive decoder and vector-tile decoder that the UI's
	// locked MapLibre installation uses, without downloading another library.
	const uiRequire = createRequire(
		join(process.cwd(), "packages/ui/package.json"),
	);
	const { PMTiles } = uiRequire("pmtiles");
	const mapRequire = createRequire(
		join(realpathSync("packages/ui/node_modules/maplibre-gl"), "package.json"),
	);
	const { VectorTile } = await import(
		pathToFileURL(mapRequire.resolve("@mapbox/vector-tile")).href
	);
	const { PbfReader } = await import(
		pathToFileURL(mapRequire.resolve("pbf")).href
	);
	const archive = new PMTiles({
		getKey: () => "samarqand-fixture",
		getBytes: async (offset: number, length: number) => ({
			data: regional.buffer.slice(
				regional.byteOffset + offset,
				regional.byteOffset + Math.min(offset + length, regional.length),
			),
		}),
	});
	expect(regional.subarray(0, 7).toString()).toBe("PMTiles");
	const header = await archive.getHeader();
	expect(header).toMatchObject({
		specVersion: 3,
		centerLat: 39.653,
		centerLon: 66.969,
		maxZoom: 15,
	});
	const tile = await archive.getZxy(15, 22479, 12446);
	expect(tile?.data).toBeDefined();
	const decoded = new VectorTile(new PbfReader(new Uint8Array(tile.data)));
	const roads = decoded.layers.roads;
	expect(roads.length).toBeGreaterThan(0);
	expect(
		Array.from(
			{ length: roads.length },
			(_, i) => roads.feature(i).properties.name,
		),
	).toContain("Registon ko'chasi");
	expect((await archive.getMetadata()).attribution).toContain("OpenStreetMap");
	const state = await shop(
		page,
		{ version: "8.0", gps: { lat: 39.653, lng: 66.969, accuracy: 15 } },
		{},
		regional,
	);
	const statuses: number[] = [];
	page.on("response", (r) => {
		if (r.url().includes("/maps/")) statuses.push(r.status());
	});
	await checkout(page, "Samarqand, Registon ko‘chasi");
	await openMap(page);
	await locate(page).click();
	await expect(confirm(page)).toBeEnabled();
	await expect(sheet(page).getByText("© OpenStreetMap")).toBeInViewport();
	await expect
		.poll(() => statuses.filter((s) => s === 206).length)
		.toBeGreaterThan(2);
	await expect(sheet(page).locator("canvas")).toBeVisible();
	await confirm(page).click();
	await expect(marked(page)).toBeVisible();
	expect(state.sent.join()).not.toMatch(/39\.653|"lat"/);
	await order(page);
	expect(state.orders[0].delivery?.location).toMatchObject({
		lat: 39.653,
		lng: 66.969,
		confirmed: true,
		source: "gps",
	});
});
test("an accepted position keeps its accuracy and nothing else", async ({
	page,
}) => {
	const state = await shop(page, {
		version: "9.1",
		gps: { ...here, accuracy: 340 },
	});
	await checkout(page);
	await openMap(page);
	await locate(page).click();
	await expect(sheet(page)).toContainText("Aniqlik taxminan 340 m");
	await shot(page, "rough-360");
	await confirm(page).click();
	await order(page);
	expect(state.orders[0].delivery).toEqual({
		address: "Mavzu 1",
		zone: "Markaz",
		location: { ...here, source: "gps", accuracy: 340, confirmed: true },
	});
	expect(await gps(page)).not.toContain("watch");
});

test("a late position changes neither a chosen pin nor a new sheet", async ({
	page,
}) => {
	const state = await shop(
		page,
		{ version: "8.0", gps: "silent" },
		{
			saved: true,
			addresses: [
				{
					address: "Mavzu 1",
					zone: "Markaz",
					location: { ...home, source: "manual" },
				},
			],
		},
	);
	const answer = () =>
		page.evaluate((at) => {
			const { waiting } = (window as unknown as { __gps: Probe }).__gps;
			for (const done of waiting.splice(0))
				done({
					latitude: at.lat,
					longitude: at.lng,
					horizontal_accuracy: 5,
				});
		}, here);
	await checkout(page, "");
	// The saved text is in the form. The saved point waits for a tap.
	await expect(address(page)).toHaveValue("Mavzu 1");
	await expect(marked(page)).toHaveCount(0);
	await button(page, "Saqlangan nuqtani ishlatish").click();
	// The request belongs to a sheet that closes before the answer.
	await openMap(page, "Nuqtani o‘zgartirish");
	await locate(page).click();
	await expect(button(page, "Aniqlanmoqda…")).toBeDisabled();
	await sheet(page).getByLabel("Xaritani yopish").click();
	await openMap(page, "Nuqtani o‘zgartirish");
	await answer();
	await page.waitForTimeout(200);
	await confirm(page).click();
	// The buyer moves the pin while the phone still searches.
	await openMap(page, "Nuqtani o‘zgartirish");
	await locate(page).click();
	await drag(page, 0, 50);
	await expect(locate(page)).toBeEnabled();
	await answer();
	await page.waitForTimeout(200);
	await confirm(page).click();
	await order(page);
	const { location } = state.orders[0].delivery ?? {};
	expect(location?.source).toBe("manual");
	// Still the longitude of the saved point, so the late answer changed nothing.
	expect(location?.lng).toBeCloseTo(home.lng, 5);
	expect(location?.lat).toBeGreaterThan(home.lat);
});

test("a refusal is explained once and the pin works by hand", async ({
	page,
}) => {
	const state = await shop(page, { version: "8.0", gps: "denied" });
	await checkout(page);
	await openMap(page);
	await locate(page).click();
	await expect(sheet(page)).toContainText("Joylashuvga ruxsat yo‘q");
	await shot(page, "denied-360");
	// Another tap asks Telegram nothing.
	await locate(page).click();
	await expect(locate(page)).toBeEnabled();
	expect(await gps(page)).toEqual(["init", "ask"]);
	await button(page, "Sozlamalarni ochish").click();
	expect(await gps(page)).toContain("settings");
	// The country is only a camera: a far map cannot be confirmed.
	await swipe(page, 0, 40);
	await expect(confirm(page)).toBeDisabled();
	await expect(sheet(page)).toContainText("kattalashtirib");
	await zoomIn(page, 11);
	await expect(confirm(page)).toBeEnabled();
	await confirm(page).click();
	await order(page);
	expect(state.orders[0].delivery?.location).toMatchObject({
		source: "manual",
		confirmed: true,
	});
});

test("Telegram without a location service", async ({ page }) => {
	await shop(page, { version: "8.0", off: true });
	await checkout(page);
	await openMap(page);
	await locate(page).click();
	await expect(sheet(page)).toContainText("Joylashuv aniqlanmadi");
	await expect(button(page, "Sozlamalarni ochish")).toHaveCount(0);
	expect(await gps(page)).toEqual(["init"]);
});

test("an older Telegram uses the position of the browser", async ({
	page,
	context,
}) => {
	await allow(context);
	await shop(page, { version: "7.10" });
	await checkout(page);
	await openMap(page);
	expect(await gps(page)).toEqual([]);
	await locate(page).click();
	await expect(confirm(page)).toBeEnabled();
	expect(await gps(page)).toEqual(["browser"]);
	await confirm(page).click();
	await expect(marked(page)).toBeVisible();
});

test("a browser that refuses or never answers", async ({ page }) => {
	await page.clock.install();
	await shop(page, { version: "7.10" });
	await checkout(page);
	await openMap(page);
	await page.evaluate(() => {
		navigator.geolocation.getCurrentPosition = (_, fail) =>
			fail?.({ code: 1 } as GeolocationPositionError);
	});
	await locate(page).click();
	await expect(sheet(page)).toContainText("Joylashuvga ruxsat yo‘q");
	await expect(button(page, "Sozlamalarni ochish")).toHaveCount(0);
	await page.evaluate(() => {
		navigator.geolocation.getCurrentPosition = () => {};
	});
	await locate(page).click();
	await expect(button(page, "Aniqlanmoqda…")).toBeVisible();
	await page.clock.runFor(21_000);
	await expect(sheet(page)).toContainText("vaqtida kelmadi");
	await expect(locate(page)).toBeEnabled();
});

test("without a map the text of the address is enough", async ({ page }) => {
	const state = await shop(page, { version: "8.0" });
	await checkout(page);
	await expect(button(page, "Xaritada belgilash")).toBeVisible();
	state.map = "lost";
	await button(page, "Xaritada belgilash").click();
	await expect(sheet(page).getByRole("alert")).toContainText(
		"Xarita yuklanmadi",
		{ timeout: 15_000 },
	);
	await shot(page, "offline-360");
	state.map = "ok";
	await button(page, "Qayta urinish").click();
	await expect(locate(page)).toBeEnabled({ timeout: 15_000 });
	await sheet(page).getByLabel("Xaritani yopish").click();
	await order(page);
	expect(state.orders[0].delivery).toEqual({
		address: "Mavzu 1",
		zone: "Markaz",
	});
});

test("an installation without the map file has no map button", async ({
	page,
}) => {
	const state = await shop(page, { version: "8.0" });
	state.map = "absent";
	await checkout(page);
	await expect.poll(() => state.ranges.length).toBe(1);
	await page.waitForTimeout(100);
	await expect(button(page, "Xaritada belgilash")).toHaveCount(0);
	await order(page);
	expect(state.orders[0].delivery).not.toHaveProperty("location");
});

test("a failed check of the map file shows no map button", async ({ page }) => {
	const state = await shop(page, { version: "8.0" });
	state.map = "lost";
	await checkout(page);
	await expect.poll(() => state.ranges.length).toBeGreaterThan(0);
	await page.waitForTimeout(100);
	await expect(button(page, "Xaritada belgilash")).toHaveCount(0);
});

test("a pickup sends no point", async ({ page }) => {
	const state = await shop(page, {
		version: "8.0",
		gps: { ...here, accuracy: 9 },
	});
	await checkout(page);
	await openMap(page);
	await locate(page).click();
	await confirm(page).click();
	await button(page, "Olib ketish").click();
	await expect(button(page, /Nuqtani|Xaritada/)).toHaveCount(0);
	await order(page);
	expect(state.orders[0]).not.toHaveProperty("delivery");
	expect(JSON.stringify(state.orders)).not.toContain("41.31");
});

test("the point follows the address and the recipient", async ({ page }) => {
	const state = await shop(
		page,
		{ version: "8.0", gps: { ...here, accuracy: 9 } },
		{
			saved: true,
			addresses: [
				{
					address: "Mavzu 1",
					zone: "Markaz",
					location: { ...home, source: "manual" },
				},
				{ address: "Sergeli 1", zone: "Sergeli", location: null },
			],
			recipients: [
				{
					name: "Ona",
					phone: "+998901115566",
					address: "Vodiy 7",
					zone: "Markaz",
					location: { ...here, source: "gps", accuracy: 12 },
				},
			],
		},
	);
	await checkout(page, "");
	const stale = page.getByText("Manzil o‘zgardi.");
	// A tap on a saved address chooses its point too.
	await button(page, "Markaz, Mavzu 1").click();
	await expect(marked(page)).toBeVisible();
	// Another house needs another confirmation. The old text brings the point back.
	await address(page).fill("Mavzu 12");
	await expect(stale).toBeVisible();
	await shot(page, "stale-360");
	await address(page).fill("Mavzu 1");
	await expect(marked(page)).toBeVisible();
	await button(page, "Sergeli, Sergeli 1").click();
	await expect(marked(page)).toHaveCount(0);
	await button(page, "Markaz, Mavzu 1").click();
	// The point of the buyer is never the point of another person.
	await page.getByText("Boshqa odam qabul qiladi").click();
	await expect(marked(page)).toHaveCount(0);
	await button(page, /^Ona/).click();
	await expect(marked(page)).toBeVisible();
	await page.getByText("Boshqa odam qabul qiladi").click();
	await expect(marked(page)).toHaveCount(0);
	await button(page, "Markaz, Mavzu 1").click();
	await address(page).fill("Navoiy 30");
	await page.getByText(/Davom etish/).click();
	await expect(page.getByText(/Tasdiqlanmagan/)).toBeVisible();
	await button(page, "Buyurtma berish").click();
	await expect(page).toHaveURL(`${origin}/status`);
	expect(state.orders[0].delivery).toEqual({
		address: "Navoiy 30",
		zone: "Markaz",
	});
	expect(state.orders[0]).not.toHaveProperty("save");
});

test("two recipients with one name keep their own points", async ({ page }) => {
	const person = (phone: string, location: object | null) => ({
		name: "Ona",
		phone,
		address: "Vodiy 7",
		zone: "Markaz",
		location,
	});
	const state = await shop(
		page,
		{ version: "8.0" },
		{
			saved: true,
			recipients: [
				person("+998901115566", { ...home, source: "manual" }),
				person("+998907778899", { ...here, source: "manual" }),
				person("+998903332211", null),
			],
		},
	);
	await checkout(page, "");
	await page.getByText("Boshqa odam qabul qiladi").click();
	const phone = page.getByLabel("Telefon").last();
	const use = button(page, "Saqlangan nuqtani ishlatish");
	const changed = page.getByText("Qabul qiluvchi o‘zgardi.");
	await button(page, "Ona, +998901115566").click();
	await expect(marked(page)).toBeVisible();
	// Another phone is another person. The point of the first one is not valid.
	await phone.fill("90 333 22 11");
	await expect(changed).toBeVisible();
	await expect(marked(page)).toHaveCount(0);
	await expect(use).toHaveCount(0);
	// The second person has an own point, which waits for a tap.
	await phone.fill("90 777 88 99");
	await expect(changed).toBeVisible();
	await use.click();
	await expect(marked(page)).toBeVisible();
	await order(page);
	expect(state.orders[0]).toMatchObject({
		recipient: { name: "Ona" },
		delivery: {
			address: "Vodiy 7",
			location: { ...here, source: "manual", confirmed: true },
		},
	});
	expect(JSON.stringify(state.orders[0])).not.toContain(String(home.lat));
});

test("the point of a saved recipient never goes to another phone", async ({
	page,
}) => {
	const state = await shop(
		page,
		{ version: "8.0" },
		{
			saved: true,
			recipients: [
				{
					name: "Ona",
					phone: "+998901115566",
					address: "Vodiy 7",
					zone: "Markaz",
					location: { ...home, source: "manual" },
				},
			],
		},
	);
	await checkout(page, "");
	await page.getByText("Boshqa odam qabul qiladi").click();
	await button(page, "Ona, +998901115566").click();
	await page.getByLabel("Telefon").last().fill("907778899");
	await order(page);
	expect(state.orders[0].delivery).toEqual({
		address: "Vodiy 7",
		zone: "Markaz",
	});
});

test("a point confirmed on the map for one recipient never goes to another", async ({
	page,
}) => {
	const state = await shop(
		page,
		{ version: "8.0" },
		{
			saved: true,
			recipients: [
				{
					name: "Ona",
					phone: "+998901115566",
					address: "Vodiy 7",
					zone: "Markaz",
					location: { ...home, source: "manual" },
				},
			],
		},
	);
	await checkout(page, "");
	await page.getByText("Boshqa odam qabul qiladi").click();
	await button(page, "Ona, +998901115566").click();
	await openMap(page, "Nuqtani o‘zgartirish");
	await drag(page, 60, 0);
	await confirm(page).click();
	await expect(marked(page)).toBeVisible();
	await page.getByLabel("Telefon").last().fill("907778899");
	await expect(page.getByText("Qabul qiluvchi o‘zgardi.")).toBeVisible();
	await expect(marked(page)).toHaveCount(0);
	await order(page);
	expect(state.orders[0].delivery).toEqual({
		address: "Vodiy 7",
		zone: "Markaz",
	});
});

test("a point before the recipient belongs to the recipient that comes next", async ({
	page,
}) => {
	const state = await shop(page, {
		version: "8.0",
		gps: { ...here, accuracy: 9 },
	});
	await checkout(page, "");
	await page.getByText("Boshqa odam qabul qiladi").click();
	await address(page).fill("Vodiy 7");
	await openMap(page);
	await locate(page).click();
	await confirm(page).click();
	const name = page.getByLabel("Qabul qiluvchining ismi");
	const phone = page.getByLabel("Telefon").last();
	const changed = page.getByText("Qabul qiluvchi o‘zgardi.");
	await name.fill("Ona");
	// A phone that is not complete yet is nobody.
	await phone.fill("90 111");
	await phone.blur();
	await phone.fill("90 111 55 66");
	await phone.blur();
	await expect(marked(page)).toBeVisible();
	// The same number in another format is the same person.
	await phone.fill("+998901115566");
	await expect(marked(page)).toBeVisible();
	await name.fill("Xola");
	await expect(changed).toBeVisible();
	await expect(marked(page)).toHaveCount(0);
	await openMap(page, "Xaritada tekshirish");
	await locate(page).click();
	await confirm(page).click();
	await expect(changed).toHaveCount(0);
	await order(page);
	expect(state.orders[0]).toMatchObject({
		recipient: { name: "Xola" },
		delivery: { address: "Vodiy 7", location: { confirmed: true } },
	});
});

test("the development server gives only valid parts of the map file", async () => {
	const root = mkdtempSync(join(tmpdir(), "map-"));
	const file = join(root, "uzbekistan.pmtiles");
	const server = createServer((request, response) =>
		serveMap(file, request, response),
	);
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	const { port } = server.address() as AddressInfo;
	const get = async (path: string, range = "", method = "GET") => {
		const response = await fetch(`http://127.0.0.1:${port}${path}`, {
			method,
			headers: range ? { Range: range } : {},
		});
		return [response.status, await response.text()];
	};
	try {
		expect(await get("/uzbekistan.pmtiles", "bytes=0-6")).toEqual([404, ""]);
		mkdirSync(file);
		expect(await get("/uzbekistan.pmtiles", "bytes=0-6")).toEqual([404, ""]);
		rmSync(file, { recursive: true });
		writeFileSync(file, "PMTiles-data");
		writeFileSync(join(root, "secret.txt"), "secret");
		expect(await get("/uzbekistan.pmtiles", "bytes=0-6")).toEqual([
			206,
			"PMTiles",
		]);
		expect(await get("/uzbekistan.pmtiles", "bytes=8-99")).toEqual([
			206,
			"data",
		]);
		for (const range of ["", "bytes=6-2", "bytes=12-", "bytes=a-b"])
			expect(await get("/uzbekistan.pmtiles", range), range).toEqual([416, ""]);
		for (const path of ["/", "/secret.txt", "/x/uzbekistan.pmtiles", "/%zz"])
			expect(await get(path, "bytes=0-6"), path).toEqual([404, ""]);
		expect((await get("/uzbekistan.pmtiles", "bytes=0-6", "POST"))[0]).toBe(
			405,
		);
	} finally {
		server.close();
		rmSync(root, { recursive: true });
	}
});

test("a point before the text belongs to the text that comes next", async ({
	page,
}) => {
	const state = await shop(page, {
		version: "8.0",
		gps: { ...here, accuracy: 9 },
	});
	await checkout(page, "");
	await openMap(page);
	await locate(page).click();
	await confirm(page).click();
	await address(page).fill("Mavzu 7, maktab yonida");
	await expect(marked(page)).toBeVisible();
	await page.getByText("Keyingi buyurtma uchun saqlash").click();
	await address(page).fill("Chorsu 2");
	await expect(page.getByText("Manzil o‘zgardi.")).toBeVisible();
	// The map opens near the old point, but the buyer has to choose again.
	await openMap(page, "Xaritada tekshirish");
	await expect(confirm(page)).toBeDisabled();
	await locate(page).click();
	await confirm(page).click();
	await order(page);
	expect(state.orders[0]).toMatchObject({
		save: true,
		delivery: { address: "Chorsu 2", location: { ...here, confirmed: true } },
	});
});

const yandex = `https://yandex.com/maps/?rtext=~${here.lat},${here.lng}&rtt=auto`;
async function panel(page: Page, permissions: string[], role: string) {
	const state = {
		location: { status: "confirmed", ...here, source: "manual" } as object,
		version: 1,
		status: "pending",
		external: undefined as "uncertain" | "booked" | undefined,
		courier: undefined as
			| { status: string; assignee: string; cash_authorized: boolean }
			| undefined,
		options: undefined as { id: string; name: string }[] | undefined,
		cash: undefined as
			| {
					payment_id: string;
					amount_minor: string;
					name: string;
					settled: boolean;
			  }[]
			| undefined,
		due: "14000000",
		actions: [] as { key: string; body: Record<string, unknown> }[],
		address: "Mavzu 1",
		edits: [] as { key: string; body: Record<string, unknown> }[],
		outside: [] as string[],
	};
	await page.route("**/*", (route) => {
		const request = route.request();
		const url = new URL(request.url());
		if (url.origin !== origin) {
			state.outside.push(request.url());
			return route.abort();
		}
		const path = url.pathname;
		if (path.startsWith("/maps/")) {
			const [, from, to] =
				/^bytes=(\d+)-(\d+)$/.exec(request.headers().range ?? "") ?? [];
			return route.fulfill({
				status: 206,
				body: tiles.subarray(Number(from), Number(to) + 1),
			});
		}
		if (!path.startsWith("/api/"))
			return route.fulfill({
				path: `apps/admin/dist${path.startsWith("/assets/") ? path : "/index.html"}`,
			});
		if (path === "/api/v1/stores")
			return route.fulfill({
				json: {
					stores: [
						{ store_id: "shop", name: "Test", active: true, role, permissions },
					],
				},
			});
		if (path.endsWith("/deliveries"))
			return route.fulfill({
				json: {
					items: [
						{
							id,
							order_number: 1001,
							status: "ready",
							created_at: "2026-12-24T10:00:00Z",
							address: state.address,
							name: "Ona",
							courier: "Bobur",
							mine: role === "courier",
						},
					],
					next_cursor: null,
				},
			});
		if (path.endsWith("/contact"))
			return route.fulfill({
				json: {
					...(!state.courier ||
					["assigned", "on_road"].includes(state.courier.status)
						? {
								phone: "+998901115566",
								name: "Ona",
								address: state.address,
								location: state.location,
							}
						: {}),
					courier: state.courier,
					version: state.version,
					cash_due_minor: state.due,
					currency: "UZS",
				},
			});
		if (path.endsWith("/actions")) {
			const body = request.postDataJSON();
			state.actions.push({
				key: request.headers()["idempotency-key"] ?? "",
				body,
			});
			state.version++;
			if (body.action === "assign")
				state.courier = {
					status: "assigned",
					assignee: body.assignee,
					cash_authorized: body.cash_authorized,
				};
			if (state.courier && body.action === "dispatch")
				state.courier.status = "on_road";
			if (state.courier && body.action === "deliver")
				state.courier.status = "delivered";
			if (state.courier && body.action === "fail")
				state.courier.status = "failed";
			if (state.courier && body.action === "returning")
				state.courier.status = "returning";
			if (body.action === "collect_cash")
				state.due = String(BigInt(state.due) - BigInt(body.amount_minor));
			if (body.action === "settle_cash" && state.cash)
				state.cash[0].settled = true;
			return route.fulfill({ json: { order_id: id } });
		}
		if (path.endsWith("/address")) {
			const body = request.postDataJSON();
			state.edits.push({
				key: request.headers()["idempotency-key"] ?? "",
				body,
			});
			state.version++;
			state.address = body.address;
			state.location = body.location
				? { status: "confirmed", ...body.location }
				: { status: "unconfirmed" };
			return route.fulfill({ json: { order_id: id } });
		}
		if (path.endsWith(`/orders/${id}`))
			return route.fulfill({
				json: {
					order_id: id,
					order_number: 1001,
					status: state.status,
					courier: state.courier,
					external_delivery_state: state.external,
					courier_options: state.options,
					courier_cash: state.cash,
					payment: state.options
						? { method: "cash", status: "unpaid" }
						: undefined,
					currency: "UZS",
					total_minor: "14000000",
					delivery_minor: "1500000",
					paid_minor: "0",
					version: state.version,
					created_at: "2026-12-24T10:00:00Z",
					delivery: true,
					address: state.address,
					location: state.location,
					recipient_name: "Ona",
					recipient_phone: "+998901115566",
					customer_name: "Ali",
					contact: "Ali, +998901234567",
					orderer: { name: "Ali", phone: "+998901234567" },
					recipient: { name: "Ona", phone: "+998901115566" },
					other_recipient: true,
					lines: [],
					history: [],
					receipts: [],
				},
			});
		return route.fulfill({ json: { items: [], capabilities: {} } });
	});
	return state;
}

test("the courier opens the route of the own delivery", async ({
	page,
	context,
}) => {
	await context.grantPermissions(["clipboard-read", "clipboard-write"], {
		origin,
	});
	const state = await panel(
		page,
		["store.read", "delivery.read", "delivery.update"],
		"courier",
	);
	await page.goto(`${origin}/delivery`);
	await button(page, /^№1001/).click();
	const card = sheet(page);
	await expect(card).toContainText("Nuqta tasdiqlangan");
	await expect(card.locator("canvas")).toBeVisible();
	const link = card.getByRole("link", { name: "Yandex Maps’da ochish" });
	await expect(link).toHaveAttribute("href", yandex);
	await expect(link).toHaveAttribute("rel", "noreferrer");
	await expect(
		card.getByRole("link", { name: "Google Maps’da ochish" }),
	).toHaveAttribute(
		"href",
		`https://www.google.com/maps/dir/?api=1&destination=${here.lat},${here.lng}`,
	);
	await card.getByRole("button", { name: "Havolani nusxalash" }).click();
	await expect(card.getByText("Havola nusxalandi")).toBeVisible();
	expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
		yandex,
	);
	// The page itself never contacts a navigation service.
	expect(state.outside.filter((u) => /yandex|google/.test(u))).toEqual([]);
	await page.waitForTimeout(800);
	await shot(page, "courier-360");
	await card.getByRole("button", { name: "Yopish" }).click();
	state.location = { status: "unconfirmed" };
	await button(page, /^№1001/).click();
	await expect(card).toContainText("Nuqta tasdiqlanmagan");
	await expect(card.getByRole("link", { name: /Maps/ })).toHaveCount(0);
	await expect(
		card.getByRole("button", { name: "Havolani nusxalash" }),
	).toHaveCount(0);
});

test("the seller corrects the address and its point", async ({
	page,
	context,
}) => {
	await allow(context);
	await page.setViewportSize({ width: 1280, height: 900 });
	const state = await panel(
		page,
		[
			"store.read",
			"customer.read",
			"order.read",
			"order.update",
			"delivery.read",
		],
		"owner",
	);
	await page.goto(`${origin}/delivery`);
	await button(page, /^№1001/).click();
	const card = page.getByRole("dialog").first();
	await expect(
		card.getByRole("link", { name: "Yandex Maps’da ochish" }),
	).toHaveAttribute("href", yandex);
	await card.getByRole("button", { name: "Manzilni o‘zgartirish" }).click();
	await card.getByLabel("Yetkazish manzili").fill("Navoiy 30");
	await expect(card).toContainText("Eski nuqta kuryerga ko‘rinmaydi");
	await card.getByLabel("Sabab").fill("Mijoz so‘radi");
	await page.waitForTimeout(800);
	await shot(page, "admin-1280");
	await card.getByRole("button", { name: "Manzilni saqlash" }).click();
	await expect(card).toContainText("Nuqta tasdiqlanmagan");
	await expect(card.getByRole("link", { name: /Maps/ })).toHaveCount(0);
	expect(state.edits[0].body).toEqual({
		expected_version: 1,
		address: "Navoiy 30",
		reason: "Mijoz so‘radi",
	});
	expect(state.edits[0].key).not.toBe("");
	// The same text can get a new point.
	await card.getByRole("button", { name: "Manzilni o‘zgartirish" }).click();
	await card.getByLabel("Sabab").fill("Nuqta");
	await expect(
		card.getByRole("button", { name: "Manzilni saqlash" }),
	).toBeDisabled();
	await card.getByRole("button", { name: "Xaritada belgilash" }).click();
	await expect(locate(page)).toBeEnabled({ timeout: 15_000 });
	// The arrow keys move the map too.
	await page.getByRole("dialog").last().locator("canvas").focus();
	await page.keyboard.press("ArrowUp");
	await expect(page.getByText(/kattalashtirib/)).toBeVisible();
	await expect(confirm(page)).toBeDisabled();
	// The panel is an ordinary web page with the position of the browser.
	await locate(page).click();
	await expect(confirm(page)).toBeEnabled();
	await confirm(page).click();
	await card.getByRole("button", { name: "Manzilni saqlash" }).click();
	await expect(card).toContainText("Nuqta tasdiqlangan");
	expect(state.edits[1].body).toMatchObject({
		expected_version: 2,
		address: "Navoiy 30",
		location: { ...here, source: "gps", accuracy: 20, confirmed: true },
	});
});

for (const width of [360, 390, 1440])
	test("own courier desk and cash custody " + width, async ({ page }) => {
		await page.setViewportSize({ width, height: 850 });
		const s = await panel(
			page,
			[
				"store.read",
				"order.read",
				"order.update",
				"customer.read",
				"delivery.read",
				"finance.record",
			],
			"owner",
		);
		s.status = "ready";
		s.options = [{ id: "courier-1", name: "Bobur" }];
		await page.goto(origin + "/delivery");
		await button(page, /^№1001/).click();
		const card = page.getByRole("dialog").first();
		await card.getByRole("button", { name: "Kuryerni biriktirish" }).click();
		await card
			.getByRole("combobox", { name: "Kuryer", exact: true })
			.selectOption("courier-1");
		await card.getByLabel("Mijozdan naqd pul olishga ruxsat berish").check();
		await shot(page, "courier-assignment-" + width);
		await card
			.getByRole("button", { name: "Biriktirish", exact: true })
			.click();
		await expect(
			card.getByRole("button", { name: "Kuryerga berildi deb belgilash" }),
		).toBeVisible();
		await expect(
			card.getByRole("button", { name: "Topshirildi", exact: true }),
		).toHaveCount(0);
		await card
			.getByRole("button", { name: "Kuryerga berildi deb belgilash" })
			.click();
		await expect(card).toContainText("Mahsulotni kuryerga berdingizmi?");
		await card.getByRole("button", { name: "Tasdiqlash", exact: true }).click();
		await expect(
			card.getByRole("button", { name: "Yetkazilganini belgilash" }),
		).toBeVisible();
		await card
			.getByRole("button", { name: "Yetkazilmaganini belgilash" })
			.click();
		await card.getByLabel("Sababi", { exact: true }).fill("Mijoz uyda yo‘q");
		await card.getByRole("button", { name: "Tasdiqlash", exact: true }).click();
		await card
			.getByRole("button", { name: "Do‘konga qaytishini belgilash" })
			.click();
		await expect(card).toContainText("Mahsulot do‘konga qaytyaptimi?");
		await card.getByRole("button", { name: "Tasdiqlash", exact: true }).click();
		await expect(card).toContainText(
			"Mahsulot omborda qabul qilinib tekshirilgach sotuvga qaytadi",
		);
		expect(s.actions.map((x) => x.body.action)).toEqual([
			"assign",
			"dispatch",
			"fail",
			"returning",
		]);
		expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
			true,
		);
	});
test("courier collects cash after actual delivery", async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 850 });
	const s = await panel(
		page,
		["store.read", "delivery.read", "delivery.update"],
		"courier",
	);
	s.courier = {
		status: "on_road",
		assignee: "courier-1",
		cash_authorized: true,
	};
	await page.goto(origin + "/delivery");
	await button(page, /^№1001/).click();
	const card = page.getByRole("dialog");
	await card.getByRole("button", { name: "Yetkazilganini belgilash" }).click();
	await card.getByRole("button", { name: "Tasdiqlash", exact: true }).click();
	await expect(card.getByRole("link", { name: /998901115566/ })).toHaveCount(0);
	await card.getByRole("button", { name: /Olingan naqd pulni yozish/ }).click();
	await card.getByLabel("Haqiqatan olingan summa, so‘m").fill("150000");
	await expect(
		card.getByRole("button", { name: "Tasdiqlash", exact: true }),
	).toBeDisabled();
	await card.getByLabel("Haqiqatan olingan summa, so‘m").fill("40000");
	await card.getByRole("button", { name: "Tasdiqlash", exact: true }).click();
	await expect(
		card.getByRole("button", { name: /Olingan naqd pulni yozish.*100/ }),
	).toBeVisible();
	await card.getByRole("button", { name: /Olingan naqd pulni yozish/ }).click();
	await card.getByRole("button", { name: "Tasdiqlash", exact: true }).click();
	await expect(
		card.getByRole("button", { name: /Olingan naqd pulni yozish/ }),
	).toHaveCount(0);
	expect(s.actions.map((x) => x.body.action)).toEqual([
		"deliver",
		"collect_cash",
		"collect_cash",
	]);
	expect(s.actions[1].body.amount_minor).toBe(4000000);
	expect(s.actions[2].body.amount_minor).toBe(10000000);
});

test("cashier settles an existing courier receipt without another buyer collection", async ({
	page,
}) => {
	await page.setViewportSize({ width: 390, height: 850 });
	const s = await panel(
		page,
		[
			"store.read",
			"order.read",
			"customer.read",
			"delivery.read",
			"finance.record",
		],
		"finance",
	);
	s.status = "completed";
	s.courier = {
		status: "delivered",
		assignee: "courier-1",
		cash_authorized: true,
	};
	s.cash = [
		{
			payment_id: "pay-one",
			amount_minor: "14000000",
			name: "Bobur",
			settled: false,
		},
	];
	await page.goto(origin + "/delivery");
	await button(page, /^№1001/).click();
	const card = page.getByRole("dialog");
	await card.getByRole("button", { name: "Kassaga qabul qilish" }).click();
	await expect(card).toContainText("Kirim ikkinchi marta yozilmaydi");
	await card.getByRole("button", { name: "Tasdiqlash", exact: true }).click();
	await expect(card).toContainText("Kassaga qabul qilingan");
	expect(s.actions.map((x) => x.body.action)).toEqual(["settle_cash"]);
	expect(s.actions[0].body.payment_id).toBe("pay-one");
});

for (const ru of [false, true])
	test(`external map is not a courier dispatch (${ru ? "RU desktop" : "UZ mobile"})`, async ({
		page,
		context,
	}, info) => {
		if (ru)
			await page.addInitScript(() => localStorage.setItem("tezroq:lang", "ru"));
		await page.setViewportSize({ width: ru ? 1440 : 360, height: 850 });
		const state = await panel(
			page,
			[
				"store.read",
				"customer.read",
				"order.read",
				"order.update",
				"delivery.read",
			],
			"owner",
		);
		state.status = "ready";
		// Never contact the actual third-party service during this test.
		await context.route("https://yandex.com/maps/**", (route) =>
			route.fulfill({ contentType: "text/html", body: "<p>Mock map only</p>" }),
		);
		await page.goto(`${origin}/delivery`);
		await button(page, /^№1001/).click();
		const card = page.getByRole("dialog").first();
		const link = card.getByRole("link", {
			name: ru ? "Открыть в Яндекс Картах" : "Yandex Maps’da ochish",
		});
		await expect(link).toHaveAttribute("href", yandex);
		await expect(
			card.getByText(ru ? /Курьер не вызван/ : /Kuryer chaqirilmagan/),
		).toBeVisible();
		const popupPromise = context.waitForEvent("page");
		await link.click();
		const popup = await popupPromise;
		await expect(popup.getByText("Mock map only")).toBeVisible();
		expect(popup.url()).toBe(yandex);
		await popup.close();
		expect(state.actions).toHaveLength(0);
		expect(state.edits).toHaveLength(0);
		expect(state.status).toBe("ready");
		await expect(link).toBeVisible();
		await card
			.getByText(ru ? /Курьер не вызван/ : /Kuryer chaqirilmagan/)
			.scrollIntoViewIfNeeded();
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth),
		).toBe(ru ? 1440 : 360);
		await page.screenshot({
			path: info.outputPath("manual-map-not-dispatch.png"),
		});
	});

test("unresolved external sandbox claim shows clear status instead of duplicate assignment", async ({
	page,
}) => {
	await page.setViewportSize({ width: 360, height: 850 });
	const state = await panel(
		page,
		[
			"store.read",
			"customer.read",
			"order.read",
			"order.update",
			"delivery.read",
		],
		"owner",
	);
	state.status = "ready";
	state.external = "uncertain";
	await page.goto(`${origin}/delivery`);
	await button(page, /^№1001/).click();
	const card = page.getByRole("dialog").first();
	await expect(
		card.getByText(/Asl so‘rov tekshirilmaguncha boshqa kuryer chaqirmang/),
	).toBeVisible();
	await expect(
		card.getByRole("button", {
			name: "Topshirilganini belgilash",
			exact: true,
		}),
	).toHaveCount(0);
	await expect(
		card.getByRole("button", { name: "Buyurtmani bekor qilish", exact: true }),
	).toHaveCount(0);
	await expect(
		card.getByRole("heading", { name: "O‘z kuryerimiz" }),
	).toHaveCount(0);
	await expect(card.getByText(/Kuryer chaqirilmagan/)).toHaveCount(0);
	expect(state.actions).toHaveLength(0);
});
