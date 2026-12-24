import { createReadStream, statSync } from "node:fs";
import { basename, join } from "node:path";
import type { Plugin } from "vite";

/**
 * Serves /maps/* from .local-maps in development, with the range requests that
 * PMTiles needs. The build never contains the map file. Caddy serves it.
 */
export function mapFiles(): Plugin {
	const root = join(import.meta.dirname, "../../.local-maps");
	return {
		name: "map-files",
		configureServer(server) {
			server.middlewares.use("/maps", (request, response) => {
				const file = join(root, basename(request.url?.split("?")[0] ?? ""));
				const size = statSync(file, { throwIfNoEntry: false })?.size;
				const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? "");
				const from = Number(range?.[1]);
				if (!size || !range || from >= size) {
					response.statusCode = size ? 416 : 404;
					return void response.end();
				}
				const to = Math.min(Number(range[2] || size - 1), size - 1);
				response.writeHead(206, {
					"Content-Type": "application/octet-stream",
					"Content-Length": to - from + 1,
					"Content-Range": `bytes ${from}-${to}/${size}`,
				});
				createReadStream(file, { start: from, end: to }).pipe(response);
			});
		},
	};
}
