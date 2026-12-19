import { test, expect } from "@playwright/test";
for (const width of [360, 390, 768, 1440]) {
	test(`product example ${width}`, async ({ page }) => {
		await page.route("https://admin.test/**", (route) => {
			const path = new URL(route.request().url()).pathname;
			return route.fulfill({
				path:
					"apps/admin/dist" +
					(path.startsWith("/assets/") ? path : "/index.html"),
			});
		});
		await page.setViewportSize({ width, height: 800 });
		await page.goto("https://admin.test/products");
		const add = page.getByText("Qo‘shish", { exact: true });
		await add.click();
		const name = page.getByLabel("Nomi");
		await expect(name).toBeFocused();
		await name.fill("Atlas");
		await page.getByLabel("Narx").fill("125000,25");
		await page.getByLabel("Miqdor").fill("1.123456");
		await page.getByLabel("Rasm").setInputFiles({
			name: "atlas.png",
			mimeType: "image/png",
			buffer: Buffer.alloc(1),
		});
		await page.getByLabel("Variantlar (vergul bilan)").fill("S,M,S");
		await add.click();
		await page.keyboard.press("Escape");
		await expect(page.getByRole("table")).toHaveCount(0);
		await add.click();
		await page.getByText("Tasdiqlash").click();
		const table = page.getByRole("table");
		for (const value of [
			"Atlas",
			"S, M atlas.png",
			"125000.25",
			"1.123456",
			"Qoralama",
		])
			await expect(table).toContainText(value);
		await page.getByLabel("Qidirish").fill("xyz");
		await expect(table).toHaveCount(0);
		await expect(page.getByRole("listitem")).toContainText("Atlas");
		await page.getByLabel("Variantlar", { exact: true }).uncheck();
		await expect(page.locator("output")).toHaveCount(0);
		await page.getByLabel("Tahrirlash huquqi").uncheck();
		await expect(add).toHaveCount(0);
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth),
		).toBe(width);
	});
}

test("schema validation and conditional submission", async ({ page }) => {
	const { createServer } = await import("vite");
	const server = await createServer({
		configFile: false,
		server: { host: "127.0.0.1", port: 0 },
	});
	try {
		await server.listen();
		const fixture = `
<div id="root"></div><script type="module">
import {createElement as h} from "react";
import {createRoot} from "react-dom/client";
import {DynamicForm, visibleFields} from "/packages/ui/components.tsx";
const fields=[
{name:"title",kind:"text",min:2,max:6},
{name:"count",kind:"number",min:1,max:4},
{name:"day",kind:"date",min:"2026-01-01"},
{name:"hour",kind:"time",max:"18:00"},
{name:"color",kind:"select",options:["red","blue"]},
{name:"sizes",kind:"multi-select",options:["S","M"]},
{name:"attach",kind:"checkbox",required:false},
{name:"photo",kind:"image",when:{field:"attach",equals:true}}
].map(f=>({label:f.name,required:true,...f}));
try{
visibleFields(["a","b"].map((name,i)=>({name,when:{field:i?"a":"b",equals:true}})),new FormData());
throw Error("cycle accepted");
}catch(e){if(e.message!=="Cyclic dependency")throw e}
createRoot(document.querySelector("#root")).render(h(DynamicForm,{fields,onSubmit:data=>document.body.dataset.result=JSON.stringify([...data])},h("button",null,"Save")));
</script>`;
		const body = await server.transformIndexHtml("/form.html", fixture);
		await page.route("**/form.html", (route) =>
			route.fulfill({ contentType: "text/html", body }),
		);
		await page.goto(`${server.resolvedUrls?.local[0]}form.html`);
		const field = (name: string) => page.locator(`[name="${name}"]`);
		const submit = () => page.getByRole("button", { name: "Save" }).click();
		await submit();
		await expect(field("title")).toBeFocused();
		await field("title").fill("Atlas");
		for (const invalid of ["0", "5"]) {
			await field("count").fill(invalid);
			await submit();
			await expect(field("count")).toBeFocused();
		}
		await field("count").fill("4");
		await field("day").fill("2026-01-01");
		await field("hour").fill("18:00");
		await field("color").selectOption("blue");
		await field("sizes").selectOption(["S", "M"]);
		await field("attach").check();
		await submit();
		await expect(field("photo")).toBeFocused();
		await field("attach").uncheck();
		await expect(field("photo")).toHaveCount(0);
		await submit();
		await expect(page.locator("body")).toHaveAttribute(
			"data-result",
			JSON.stringify([
				["title", "Atlas"],
				["count", "4"],
				["day", "2026-01-01"],
				["hour", "18:00"],
				["color", "blue"],
				["sizes", "S"],
				["sizes", "M"],
			]),
		);
	} finally {
		await server.close();
	}
});
