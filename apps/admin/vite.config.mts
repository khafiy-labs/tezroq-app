import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

export default defineConfig({
	publicDir: "../../packages/ui/public",
	plugins: [tailwindcss()],
});
