import { useLayoutEffect, useSyncExternalStore } from "react";

const listeners = new Set<() => void>();
let count = 0;
function add(change: number) {
	count += change;
	for (const notify of listeners) notify();
}
/** Keeps the screen loader open while a part of the page has no data. */
export function useLoading(active: boolean) {
	// A layout effect runs before the paint, so the loader has no gap between two requests.
	useLayoutEffect(() => {
		if (!active) return;
		add(1);
		return () => add(-1);
	}, [active]);
}
export function useAnyLoading() {
	return useSyncExternalStore(
		(notify) => {
			listeners.add(notify);
			return () => listeners.delete(notify);
		},
		() => count > 0,
	);
}

/** Fast store switches do not flash the full-screen loader. */
const patience = 180;
let timer: ReturnType<typeof setTimeout> | undefined;
let covered = true;
/**
 * An initial load or a store switch covers the previous data. A regular page
 * transition uses the smaller page loader instead. Hide immediately on readiness.
 */
export function useScreenLoader(
	{ screen, part }: { screen: boolean; part: boolean },
	label: string,
) {
	useLayoutEffect(() => {
		const loader = document.getElementById("loader");
		if (!loader) return;
		clearTimeout(timer);
		covered = screen || (covered && part);
		const status = loader.querySelector("[role=status]");
		if (status) status.textContent = label;
		if (covered) {
			if (loader.hidden)
				timer = setTimeout(() => {
					loader.hidden = false;
				}, patience);
			return;
		}
		loader.hidden = true;
	}, [screen, part, label]);
}
