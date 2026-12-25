import { defineConfig, devices } from "@playwright/test";
export default defineConfig({
	// Without motion the loader closes when the data arrives. loading.spec.ts checks the motion.
	use: { contextOptions: { reducedMotion: "reduce" } },
	outputDir: "../node_modules/.test-results",
	projects: [
		{ name: "desktop", testIgnore: "purchase.spec.ts" },
		{ name: "android", testMatch: "purchase.spec.ts", use: devices["Pixel 7"] },
		{
			name: "ios",
			testMatch: "purchase.spec.ts",
			// CI installs WebKit. Elsewhere the iPhone is emulated in Chromium.
			use: {
				...devices["iPhone 15"],
				browserName: process.env.CI ? "webkit" : "chromium",
			},
		},
		{
			name: "safari",
			testMatch: ["plan.spec.ts", "platform.spec.ts"],
			grep: /plan/,
			use: {
				...devices["Desktop Safari"],
				browserName: process.env.CI ? "webkit" : "chromium",
			},
		},
	],
});
