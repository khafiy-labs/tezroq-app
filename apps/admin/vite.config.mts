import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";
import { mapFiles } from "../../packages/ui/map-files";

export default defineConfig({
	publicDir: "../../packages/ui/public",
	plugins: [tailwindcss(), mapFiles()],
	server: {
		port: 5173,
		strictPort: true,
		proxy: {
			"/api": "http://127.0.0.1:18080",
			"/login": "http://127.0.0.1:18080",
			// The API accepts writes from one origin only.
			"/platform": "http://127.0.0.1:5174",
		},
	},
});
