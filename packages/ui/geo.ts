// The delivery point without the map: types, the device position and the links
// for navigation. The map itself loads only when somebody opens it.
import { useEffect, useState } from "react";
import { webApp } from "./telegram";

/** A point that a person confirmed. The server never treats it as a proof. */
export type Pin = {
	lat: number;
	lng: number;
	source: "gps" | "manual";
	/** Radius in meters. Only a device position has it. */
	accuracy?: number;
};
/** The point in an answer of the server. */
export type DeliveryLocation = Partial<Pin> & {
	status: "confirmed" | "approximate" | "unconfirmed";
	confirmed_at?: string;
};
/** The request form of a point. */
export const confirmedPin = ({ lat, lng, source, accuracy }: Pin) => ({
	lat,
	lng,
	source,
	...(source === "gps" && accuracy !== undefined && { accuracy }),
	confirmed: true,
});

/** From this radius a position can be at another house. The server has the same limit. */
export const roughFrom = 100;

// The route starts at the current place of the courier. The links contain the
// coordinates and nothing about the order or the person.
/** Opens the app when the phone has it, and the web map otherwise. */
export const yandexRoute = ({ lat, lng }: Pick<Pin, "lat" | "lng">) =>
	`https://yandex.com/maps/?rtext=~${lat},${lng}&rtt=auto`;
export const googleRoute = ({ lat, lng }: Pick<Pin, "lat" | "lng">) =>
	`https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`;

/** One PMTiles file on a server with range requests. docs/maps.md explains it. */
export const mapTiles =
	import.meta.env.VITE_MAP_TILES_URL || "/maps/uzbekistan.pmtiles";

let published: Promise<boolean> | undefined;
/** True only after the server proved that it has the map file. A failed request is repeated later. */
function mapPublished() {
	published ??= fetch(mapTiles, {
		headers: { Range: "bytes=0-6" },
		credentials: "omit",
	})
		.then(async (r) => {
			if (r.status >= 500) throw new Error();
			// A server without ranges would send the whole file.
			if (r.status !== 206) {
				await r.body?.cancel();
				return false;
			}
			return (await r.text()) === "PMTiles";
		})
		.catch(() => {
			published = undefined;
			return false;
		});
	return published;
}

/** True when this installation has a map. It asks the server once. */
export function useMap(wanted = true) {
	const [ready, setReady] = useState(false);
	useEffect(() => {
		let live = true;
		if (wanted) void mapPublished().then((yes) => live && setReady(yes));
		return () => {
			live = false;
		};
	}, [wanted]);
	return ready;
}

export type LocateProblem = "denied" | "unavailable" | "timeout";
export type Fix = { lat: number; lng: number; accuracy?: number };
type Answer = Fix | LocateProblem;

const answerTime = 20_000;
function fix(
	lat?: number | null,
	lng?: number | null,
	accuracy?: number | null,
): Answer {
	if (
		typeof lat !== "number" ||
		typeof lng !== "number" ||
		!(Math.abs(lat) <= 90 && Math.abs(lng) <= 180) ||
		(lat === 0 && lng === 0)
	)
		return "unavailable";
	// The other data, for example the speed and the altitude, stays here.
	return typeof accuracy === "number" && accuracy >= 0 && accuracy <= 1e6
		? { lat, lng, accuracy }
		: { lat, lng };
}
const manager = () => {
	const app = webApp();
	return app?.isVersionAtLeast?.("8.0") ? app.LocationManager : undefined;
};
/**
 * Asks for the position once. Call it only after a tap on the location button.
 * It always answers, because some web views never call back.
 */
export function locate(): Promise<Answer> {
	return new Promise((resolve) => {
		const timer = setTimeout(() => resolve("timeout"), answerTime);
		const done = (answer: Answer) => {
			clearTimeout(timer);
			resolve(answer);
		};
		const telegram = manager();
		try {
			if (telegram) {
				const ask = () => {
					if (!telegram.isLocationAvailable) return done("unavailable");
					// Telegram does not ask again after a refusal. Its settings can change that.
					if (telegram.isAccessRequested && !telegram.isAccessGranted)
						return done("denied");
					telegram.getLocation((data) =>
						done(
							data
								? fix(data.latitude, data.longitude, data.horizontal_accuracy)
								: "denied",
						),
					);
				};
				if (telegram.isInited) ask();
				else
					telegram.init(() => {
						try {
							ask();
						} catch {
							done("unavailable");
						}
					});
				return;
			}
			if (!globalThis.isSecureContext || !navigator.geolocation)
				return done("unavailable");
			navigator.geolocation.getCurrentPosition(
				({ coords }) =>
					done(fix(coords.latitude, coords.longitude, coords.accuracy)),
				(e) =>
					done(
						e.code === 1 ? "denied" : e.code === 3 ? "timeout" : "unavailable",
					),
				{ enableHighAccuracy: true, timeout: 15_000, maximumAge: 0 },
			);
		} catch {
			done("unavailable");
		}
	});
}
/** Opens the location settings of the bot, or undefined when there are none. */
export function locationSettings() {
	const telegram = manager();
	return telegram?.isLocationAvailable
		? () => void telegram.openSettings()
		: undefined;
}
