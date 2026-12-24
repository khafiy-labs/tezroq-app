// The map. Only map-picker.tsx imports this file, and it does so on demand.
import { layers, namedFlavor } from "@protomaps/basemaps";
import {
	addProtocol,
	AttributionControl,
	type LayerSpecification,
	Map as MapLibre,
	removeProtocol,
	setWorkerUrl,
} from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import "maplibre-gl/dist/maplibre-gl.css";
import { Protocol } from "pmtiles";
import { type Ref, useEffect, useImperativeHandle, useRef } from "react";
import { mapTiles } from "./geo";

setWorkerUrl(workerUrl);
const startTime = 20_000;
const attribution =
	'<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap</a> · <a href="https://protomaps.com" target="_blank" rel="noreferrer">Protomaps</a>';

/** Without a sprite and glyphs the page needs no other files. The device draws the letters. */
function style(dark: boolean, ru: boolean) {
	const all = layers("map", namedFlavor(dark ? "dark" : "light"), {
		lang: ru ? "ru" : "uz",
	}) as LayerSpecification[];
	return all.flatMap((layer): LayerSpecification[] => {
		if (layer.id === "roads_oneway" || layer.id === "roads_shields") return [];
		if (layer.type !== "symbol") return [layer];
		const { "icon-image": _, ...layout } = layer.layout ?? {};
		return [{ ...layer, layout }];
	});
}

export type Camera = { lat: number; lng: number; zoom: number };
export type MapHandle = {
	/** Moves at once. An animation could be confirmed in the middle. */
	jump(camera: Camera): void;
	zoom(by: number): void;
};
export default function MapView({
	start,
	label,
	ru,
	still = false,
	onMove,
	onReady,
	onFail,
	onGap,
	ref,
}: {
	start: Camera;
	label: string;
	ru: boolean;
	/** A picture without gestures. */
	still?: boolean;
	/** `byHand` is false for a movement that the page made. */
	onMove?: (camera: Camera, byHand: boolean) => void;
	onReady?: () => void;
	/** The map cannot be shown at all. */
	onFail: () => void;
	/** A part of the map did not load. */
	onGap?: () => void;
	ref?: Ref<MapHandle>;
}) {
	const box = useRef<HTMLDivElement>(null);
	const map = useRef<MapLibre>(undefined);
	const latest = useRef({ onMove, onReady, onFail, onGap });
	latest.current = { onMove, onReady, onFail, onGap };
	useImperativeHandle(ref, () => ({
		jump: ({ lat, lng, zoom }) =>
			map.current?.jumpTo({ center: [lng, lat], zoom }),
		zoom: (by) =>
			map.current?.easeTo({
				zoom: map.current.getZoom() + by,
				duration: matchMedia("(prefers-reduced-motion: reduce)").matches
					? 0
					: 200,
			}),
	}));
	// biome-ignore lint/correctness/useExhaustiveDependencies: the map keeps its own camera
	useEffect(() => {
		let ready = false;
		let failed = false;
		let view: MapLibre | undefined;
		const fail = () => {
			if (ready || failed) return;
			failed = true;
			latest.current.onFail();
		};
		const timer = setTimeout(fail, startTime);
		// A new protocol forgets a file header that failed before.
		removeProtocol("pmtiles");
		addProtocol("pmtiles", new Protocol().tile);
		try {
			view = new MapLibre({
				container: box.current as HTMLDivElement,
				style: {
					version: 8,
					sources: {
						map: {
							type: "vector",
							url: "pmtiles://" + new URL(mapTiles, location.href).href,
							attribution,
						},
					},
					layers: style(document.documentElement.dataset.theme === "dark", ru),
				},
				center: [start.lng, start.lat],
				zoom: start.zoom,
				minZoom: 4,
				maxZoom: 19,
				interactive: !still,
				attributionControl: false,
				dragRotate: false,
				pitchWithRotate: false,
				touchPitch: false,
				locale: { "Map.Title": label },
			});
			view.touchZoomRotate?.disableRotation();
			view.keyboard?.disableRotation();
			// The licence needs a visible text, so it never folds.
			view.addControl(
				new AttributionControl({ compact: false }),
				"bottom-right",
			);
			view.on("error", () => {
				if (ready) latest.current.onGap?.();
				else fail();
			});
			view.on("load", () => {
				if (failed) return;
				ready = true;
				clearTimeout(timer);
				latest.current.onReady?.();
			});
			view.on("move", (e) => {
				const { lat, lng } = view?.getCenter().wrap() ?? start;
				latest.current.onMove?.(
					{ lat, lng, zoom: view?.getZoom() ?? start.zoom },
					!!(e as { originalEvent?: unknown }).originalEvent,
				);
			});
			map.current = view;
		} catch {
			// The device has no WebGL2.
			fail();
		}
		return () => {
			ready = failed = true;
			clearTimeout(timer);
			map.current = undefined;
			view?.remove();
		};
	}, [ru]);
	// MapLibre sets its own position on the box, so another element gives the size.
	return (
		<div className="absolute inset-0">
			<div ref={box} className="size-full" />
		</div>
	);
}
