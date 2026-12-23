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

/** A store that is ready before this time opens without the loader. */
const patience = 300;
const fade = 200;
/** The part of the animation at which the two drops become the symbol again. */
const drawn = 0.64;
let timer: ReturnType<typeof setTimeout> | undefined;
let covered = true;
/**
 * Controls the loader of apps/admin/index.html. It is open from the first paint,
 * and it closes after the mark is complete, also when the data arrives earlier.
 * `screen` opens it. `part` only keeps it open, so a new page does not open it.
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
		if (covered) {
			delete loader.dataset.closing;
			if (loader.hidden)
				timer = setTimeout(() => {
					loader.dataset.reopened = "";
					const status = loader.querySelector("[role=status]");
					if (status) status.textContent = label;
					loader.hidden = false;
				}, patience);
			return;
		}
		if (loader.hidden) return;
		// Reduced motion has no animation and no wait.
		const mark = loader.querySelector(".splash-mark")?.getAnimations()[0];
		const timing = mark?.effect?.getComputedTiming();
		// The delay is negative, so the animation starts after its first frames.
		const complete =
			Number(timing?.duration ?? 0) * drawn + (timing?.delay ?? 0);
		const wait = complete - Number(mark?.currentTime ?? 0);
		timer = setTimeout(
			() => {
				loader.dataset.closing = "";
				timer = setTimeout(
					() => {
						loader.hidden = true;
						delete loader.dataset.closing;
					},
					mark ? fade : 0,
				);
			},
			Math.max(0, wait),
		);
	}, [screen, part, label]);
}
