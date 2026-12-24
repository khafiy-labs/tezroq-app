import { createReadStream, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import type { Plugin } from "vite";

/**
 * Serves /maps/uzbekistan.pmtiles from .local-maps in development, with the
 * range requests that PMTiles needs. Every other path below /maps is a 404. The
 * build never contains the map file. Caddy serves it.
 */
export function mapFiles(): Plugin {
	return {
		name: "map-files",
		configureServer(server) {
			// The root is apps/admin or apps/storefront.
			const file = join(
				server.config.root,
				"../../.local-maps/uzbekistan.pmtiles",
			);
			server.middlewares.use("/maps", (request, response) =>
				serveMap(file, request, response),
			);
		},
	};
}

/** The URL of the request has no /maps. */
export function serveMap(
	file: string,
	request: IncomingMessage,
	response: ServerResponse,
) {
	const end = (status: number, headers = {}) =>
		void response.writeHead(status, headers).end();
	if (request.url?.split("?")[0] !== "/uzbekistan.pmtiles") return end(404);
	let size = 0;
	try {
		const stat = statSync(file);
		if (stat.isFile()) size = stat.size;
	} catch {
		// The file is absent or not readable.
	}
	if (!size) return end(404);
	if (request.method !== "GET") return end(405, { Allow: "GET" });
	const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? "");
	const from = Number(range?.[1]);
	const to = Math.min(Number(range?.[2] || size - 1), size - 1);
	// Also true without a range, because NaN is never smaller.
	if (!(from <= to)) return end(416, { "Content-Range": `bytes */${size}` });
	const stream = createReadStream(file, { start: from, end: to });
	stream.once("open", () => {
		response.writeHead(206, {
			"Content-Type": "application/octet-stream",
			"Content-Length": to - from + 1,
			"Content-Range": `bytes ${from}-${to}/${size}`,
		});
		stream.pipe(response);
	});
	stream.once("error", () =>
		response.headersSent ? response.destroy() : end(404),
	);
	response.once("close", () => stream.destroy());
}
