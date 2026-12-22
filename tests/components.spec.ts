import { test, expect } from "@playwright/test";

test("schema validation and conditional submission", async ({ page }) => {
	const { createServer } = await import("vite");
	const server = await createServer({
		configFile: false,
		// Specs run at the same time and must not share the dependency cache.
		cacheDir: "node_modules/.vite-components",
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
