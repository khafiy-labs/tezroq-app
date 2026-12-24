import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";
import { mapFiles } from "../../packages/ui/map-files";

export default defineConfig({
	publicDir: "../../packages/ui/public",
	plugins: [tailwindcss(), mapFiles()],
});
