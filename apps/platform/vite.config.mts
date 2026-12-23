import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

export default defineConfig({
	base: "/platform/",
	publicDir: "../../packages/ui/public",
	plugins: [tailwindcss()],
	server: { host: "127.0.0.1", port: 5174, strictPort: true },
});
