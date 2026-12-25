import { useEffect, useRef } from "react";
import { onReturn } from "./telegram";

export const chatEvents = [
	"chat.message.v1",
	"chat.status.v1",
	"chat.updated.v1",
];
export const orderEvents = [
	"order.created.v1",
	"order.updated.v1",
	"order.stock_review_required.v1",
	"payment.recorded.v1",
];
const pause = 30_000;

type Listener = { kinds: string[]; signal: () => void };
type Hub = { listeners: Set<Listener>; stop: () => void };
// The API permits two streams for a user, so one page shares one stream.
const hubs = new Map<string, Hub>();

function connectHub(store: string): Hub {
	const listeners = new Set<Listener>();
	const all = () => {
		for (const listener of [...listeners]) listener.signal();
	};
	let source: EventSource;
	function connect() {
		source = new EventSource(
			`/api/v1/stores/${encodeURIComponent(store)}/events`,
		);
		source.addEventListener("open", all);
		for (const kind of [...chatEvents, ...orderEvents])
			source.addEventListener(kind, () => {
				for (const listener of [...listeners])
					if (listener.kinds.includes(kind)) listener.signal();
			});
	}
	connect();
	const timer = setInterval(() => {
		if (source.readyState === EventSource.OPEN) return;
		all();
		// The browser gives up after a refusal, for example of too many streams.
		if (source.readyState === EventSource.CLOSED) connect();
	}, pause);
	const leave = onReturn(all);
	return {
		listeners,
		stop() {
			source.close();
			clearInterval(timer);
			leave();
		},
	};
}

/**
 * Calls `changed` after each event of these kinds, after each connection and on
 * the return to the page, because the stream does not repeat what it sent while
 * the client was away. Without a stream it calls every 30 seconds.
 */
export function useStoreEvents(
	store: string | undefined,
	kinds: string[],
	changed: () => void,
) {
	const latest = useRef(changed);
	latest.current = changed;
	useEffect(() => {
		if (!store) return;
		const hub = hubs.get(store) ?? connectHub(store);
		hubs.set(store, hub);
		const listener = { kinds, signal: () => latest.current() };
		hub.listeners.add(listener);
		return () => {
			hub.listeners.delete(listener);
			if (hub.listeners.size) return;
			hub.stop();
			hubs.delete(store);
		};
	}, [store, kinds]);
}
