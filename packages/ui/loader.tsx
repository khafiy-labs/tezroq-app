import { useLayoutEffect, useState, useSyncExternalStore } from "react";
import mark from "./assets/tezroq-symbol-primary.svg";
import { cn } from "./cn";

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

/** Covers the screen. apps/admin/index.html has the same markup for the time before the script. */
export function ScreenLoader({ ru, delay }: { ru: boolean; delay: boolean }) {
	// A loader that is open does not start its fade again.
	const [late] = useState(delay);
	return (
		<div
			data-loader
			className={cn(
				"fixed inset-0 z-40 grid place-items-center bg-canvas",
				late && "transition-opacity delay-150 duration-150 starting:opacity-0",
			)}
		>
			<div className="relative grid size-20 place-items-center">
				<span className="absolute inset-0 rounded-full border-3 border-divider border-t-accent motion-safe:animate-spin" />
				<img src={mark} alt="" className="size-10" />
			</div>
			<output className="sr-only">{ru ? "Загрузка…" : "Yuklanmoqda…"}</output>
		</div>
	);
}
