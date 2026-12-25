import { useCallback, useEffect, useRef, useState } from "react";
import { request } from "./session";

export type Delivery =
	| "received"
	| "pending"
	| "retry"
	| "sent"
	| "failed"
	| "uncertain";
export type ChatPhoto = {
	id: string;
	status: "pending" | "ready" | "failed";
	width: number | null;
	height: number | null;
};
export type Message = {
	id: string;
	/** Position in the conversation. */
	seq: string;
	direction: "in" | "out";
	text: string;
	photo: ChatPhoto | null;
	order_id: string | null;
	order_number?: number | null;
	reply_to: string | null;
	status: Delivery;
	error: string;
	next_attempt_at: string | null;
	created_at: string;
	/** A notice about an order that no person wrote. */
	automatic?: boolean;
	requested_date?: string;
	inquiry_cart?: {
		variant_id: string;
		quantity: string;
		name: string;
		options: string[];
	}[];
};
type Page = {
	items: Message[];
	next_cursor: string | null;
	more_after: boolean;
};

const kinds = ["chat.message.v1", "chat.status.v1", "chat.updated.v1"];
const pause = 30_000;

/**
 * Calls `changed` after each chat event of the store and after each connection,
 * because the stream does not repeat what it sent while the client was away.
 * Without a stream it calls every 30 seconds.
 */
export function useChatEvents(store: string, changed: () => void) {
	const latest = useRef(changed);
	latest.current = changed;
	useEffect(() => {
		const signal = () => latest.current();
		let source: EventSource;
		function connect() {
			source = new EventSource(
				`/api/v1/stores/${encodeURIComponent(store)}/events`,
			);
			source.addEventListener("open", signal);
			for (const kind of kinds) source.addEventListener(kind, signal);
		}
		connect();
		const timer = setInterval(() => {
			if (source.readyState === EventSource.OPEN) return;
			signal();
			// The browser gives up after a refusal, for example of too many streams.
			if (source.readyState === EventSource.CLOSED) connect();
		}, pause);
		const visible = () => {
			if (document.visibilityState === "visible") signal();
		};
		window.addEventListener("online", signal);
		document.addEventListener("visibilitychange", visible);
		return () => {
			source.close();
			clearInterval(timer);
			window.removeEventListener("online", signal);
			document.removeEventListener("visibilitychange", visible);
		};
	}, [store]);
}

const at = (message?: Message) => Number(message?.seq ?? 0);
/** The status of the message or its photo can still change without a person. */
const unsettled = (message: Message) =>
	message.status === "pending" ||
	message.status === "retry" ||
	message.photo?.status === "pending";

/** The loaded messages of one conversation, oldest first and each only once. */
export function useThread(path: string) {
	const [items, setItems] = useState<Message[]>();
	const [older, setOlder] = useState<string | null>(null);
	const [error, setError] = useState<unknown>();
	const [paging, setPaging] = useState(false);
	const [pagingFailed, setPagingFailed] = useState(false);
	const list = useRef<Message[]>([]);
	const work = useRef({ busy: false, again: false, stopped: false });
	const lock = useRef(false);

	const put = useCallback(
		(found: Message[], drop?: (m: Message) => boolean) => {
			const byID = new Map(
				list.current.filter((m) => !drop?.(m)).map((m) => [m.id, m]),
			);
			for (const message of found) byID.set(message.id, message);
			list.current = [...byID.values()].sort((a, b) => at(a) - at(b));
			setItems(list.current);
		},
		[],
	);

	const pull = useCallback(async () => {
		const get = (query: string) => request<Page>(`${path}/messages?${query}`);
		// The newest page always: a status changes without a new sequence.
		const oldest = at(list.current[0]);
		const page = await get("limit=50");
		if (work.current.stopped) return;
		const first = at(page.items[0]);
		const last = at(page.items.at(-1));
		// Then the gap between the known messages and that page. The page joins the
		// list only after it, so messages that arrive meanwhile leave no hole.
		for (let more = list.current.length > 0; more; ) {
			const known = at(list.current.at(-1));
			if (known >= first) break;
			const gap = await get(`limit=100&after=${known}`);
			if (work.current.stopped) return;
			put(gap.items);
			more = gap.more_after && gap.items.length > 0;
		}
		const fresh = new Set(page.items.map((m) => m.id));
		put(
			page.items,
			(m) =>
				!page.items.length ||
				(at(m) >= first && at(m) <= last && !fresh.has(m.id)),
		);
		if (!oldest || !first || first <= oldest) setOlder(page.next_cursor);
		// A message above that page can also wait for its result.
		for (const message of list.current.filter(
			(m) => at(m) < first && unsettled(m),
		)) {
			const one = await get(`limit=1&after=${at(message) - 1}`);
			if (work.current.stopped) return;
			put(one.items);
		}
	}, [path, put]);

	/** Reads what changed. Calls during a run start only one more run. */
	const sync = useCallback(async () => {
		const state = work.current;
		if (state.busy) {
			state.again = true;
			return;
		}
		state.busy = true;
		do {
			state.again = false;
			try {
				await pull();
				if (!state.stopped) setError(undefined);
			} catch (e) {
				if (!state.stopped) setError(e);
			}
		} while (state.again && !state.stopped);
		state.busy = false;
	}, [pull]);

	useEffect(() => {
		// Development mode mounts twice, so the second run must not find a stop.
		const state = { busy: false, again: false, stopped: false };
		work.current = state;
		void sync();
		return () => {
			state.stopped = true;
		};
	}, [sync]);

	async function loadOlder() {
		if (!older || lock.current) return;
		lock.current = true;
		setPaging(true);
		setPagingFailed(false);
		try {
			const page = await request<Page>(
				`${path}/messages?limit=50&cursor=${encodeURIComponent(older)}`,
			);
			put(page.items);
			setOlder(page.next_cursor);
		} catch {
			setPagingFailed(true);
		} finally {
			lock.current = false;
			setPaging(false);
		}
	}
	/** Shows a message at once. A newer copy from the stream stays. */
	function add(message: Message) {
		if (!list.current.some((m) => m.id === message.id)) put([message]);
		void sync();
	}
	return {
		items,
		error,
		older: !!older,
		paging,
		pagingFailed,
		loadOlder,
		sync,
		add,
	};
}
