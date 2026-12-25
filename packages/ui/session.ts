import {
	type QueryClient,
	useIsMutating,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useRef, useSyncExternalStore } from "react";

export type Language = "uz-Latn" | "ru";
export type Store = {
	organization_id: string;
	store_id: string;
	active: boolean;
	name: string;
	slug?: string;
	role?: string;
	permissions?: string[];
	/** Set while a platform admin keeps the store suspended. */
	suspended_reason?: string;
	/** State of the first questions. An older store has none. */
	setup?: "pending" | "done";
	/** The store opened at least one time. Only a new store that never opened gives false. */
	launched?: boolean;
	/** Sections that the owner hid in the menu. */
	hidden_sections?: string[];
	/** Set only for the store that a platform admin opened for a limited time. */
	support_until?: string;
};
export type MyStores = {
	stores: Store[];
	/** Path of the platform panel. Only a platform admin gets it. */
	platform_path?: string;
};
/** Why the plan of the store refused an action. */
export type PlanRefusal = {
	metric: string;
	used: number;
	/** 0 means that the plan does not include the feature. */
	limit: number;
	reset_at: string | null;
	allowed_action: string;
};
export class ApiError extends Error {
	constructor(
		readonly status: number,
		readonly code?: string,
		readonly fields: { path: string; value: string }[] = [],
		/** The refused field of the request. */
		readonly field?: string,
		readonly plan?: PlanRefusal,
	) {
		super();
	}
}

const renewEvery = 30 * 60_000;
const renewedKey = "tezroq:renewed";
const listeners = new Set<() => void>();
let signedOut = false;
let attempted = 0;
let renewedHere = 0;

function setSignedOut(value: boolean) {
	if (signedOut === value) return;
	signedOut = value;
	for (const notify of listeners) notify();
}
export function useSignedOut() {
	return useSyncExternalStore(
		(notify) => {
			listeners.add(notify);
			return () => listeners.delete(notify);
		},
		() => signedOut,
	);
}
const returnKey = "tezroq:return";
/** Keeps the page of this tab, with the invitation token in its hash, during a login. */
export function rememberPage() {
	try {
		sessionStorage.setItem(
			returnKey,
			location.pathname + location.search + location.hash,
		);
	} catch {
		/* The login then opens the home page. */
	}
}
/** Gives the page back only if it is a page of this panel on this origin. */
function ownPage(page: string) {
	const base = import.meta.env.BASE_URL;
	// A browser reads a backslash as "/" and drops control characters.
	if (!page.startsWith(base) || /[\\\s\p{Cc}]/u.test(page)) return;
	const { origin, pathname, search, hash } = new URL(page, location.origin);
	const path = decodeURIComponent(pathname);
	if (
		origin !== location.origin ||
		!pathname.startsWith(base) ||
		/\/\/|[\\\p{Cc}]/u.test(path) ||
		path === `${base}sign-in`
	)
		return;
	return pathname + search + hash;
}
export function takePage() {
	try {
		const page = sessionStorage.getItem(returnKey);
		sessionStorage.removeItem(returnKey);
		const own = page && ownPage(page);
		if (own) return own;
	} catch {
		/* Open the home page. */
	}
	return import.meta.env.BASE_URL;
}
/** The public page starts a new visit, so an older page must not open after the login. */
export function forgetPage() {
	try {
		sessionStorage.removeItem(returnKey);
	} catch {
		/* There is no page without the storage. */
	}
}
const storeKey = "tezroq:store";
/** The store that this browser selected last. A new session opens it again. */
export function lastStore() {
	try {
		return localStorage.getItem(storeKey) ?? "";
	} catch {
		return "";
	}
}
export function rememberStore(id: string) {
	try {
		localStorage.setItem(storeKey, id);
	} catch {
		/* The first store opens next time. */
	}
}
export function signedIn() {
	setSignedOut(false);
}

async function exclusive<T>(run: () => Promise<T>): Promise<T> {
	if (!navigator.locks) return run();
	return await navigator.locks.request("tezroq:session", run);
}
function renewedAt() {
	try {
		return Math.max(renewedHere, Number(localStorage.getItem(renewedKey)) || 0);
	} catch {
		return renewedHere;
	}
}
function post(action: string) {
	return fetch("/api/v1/auth/" + action, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: "{}",
	}).catch(() => undefined);
}

async function renew() {
	if (Date.now() - Math.max(renewedAt(), attempted) < renewEvery) return;
	attempted = Date.now();
	await exclusive(async () => {
		if (Date.now() - renewedAt() < renewEvery) return;
		const response = await post("refresh");
		if (response?.status !== 204) return;
		renewedHere = Date.now();
		try {
			localStorage.setItem(renewedKey, String(renewedHere));
		} catch {
			/* This tab still knows the time. */
		}
	});
}

/** fetch does not report the progress of an upload, but XMLHttpRequest does. */
function upload(
	url: string,
	file: Blob,
	signal: AbortSignal,
	onProgress: (percent: number) => void,
) {
	return new Promise<Response>((resolve, reject) => {
		const xhr = new XMLHttpRequest();
		const abort = () => xhr.abort();
		xhr.open("POST", url);
		xhr.setRequestHeader("Content-Type", file.type);
		xhr.upload.onprogress = ({ loaded, total }) =>
			onProgress(total ? Math.floor((loaded * 100) / total) : 0);
		xhr.onload = () =>
			resolve(new Response(xhr.responseText, { status: xhr.status }));
		xhr.onerror = xhr.onabort = () => reject(new Error("No answer"));
		xhr.onloadend = () => signal.removeEventListener("abort", abort);
		signal.addEventListener("abort", abort);
		if (signal.aborted) return reject(new Error("Aborted"));
		xhr.send(file);
	});
}

/** Sends the bytes of one file. */
export function sendFile<T>(
	path: string,
	file: Blob,
	signal: AbortSignal,
	onProgress: (percent: number) => void,
) {
	return answer<T>(() => upload("/api/v1/" + path, file, signal, onProgress));
}
export function request<T>(
	path: string,
	init: RequestInit = {},
	/** Reads the answer, for example when JSON.parse would lose digits. */
	read?: (response: Response) => Promise<T>,
) {
	return answer<T>(
		() => fetch("/api/v1/" + path, { cache: "no-store", ...init }),
		read,
	);
}
/** Every item of a list, page by page. The path can have a query. */
export async function requestAll<T>(path: string, signal?: AbortSignal) {
	const items: T[] = [];
	let cursor = "";
	do {
		const page = await request<{ items: T[]; next_cursor?: string }>(
			`${path}${path.includes("?") ? "&" : "?"}limit=100${cursor && "&cursor=" + encodeURIComponent(cursor)}`,
			{ signal },
		);
		items.push(...page.items);
		cursor = page.next_cursor ?? "";
	} while (cursor);
	return items;
}
function onConnection(notify: () => void) {
	window.addEventListener("online", notify);
	window.addEventListener("offline", notify);
	return () => {
		window.removeEventListener("online", notify);
		window.removeEventListener("offline", notify);
	};
}
/** False while the device has no network. */
export function useOnline() {
	return useSyncExternalStore(onConnection, () => navigator.onLine);
}
async function answer<T>(
	start: () => Promise<Response>,
	read: (response: Response) => Promise<T> = (response) => response.json(),
): Promise<T> {
	const send = () =>
		start().catch(() => {
			throw new ApiError(0);
		});
	const started = Date.now();
	let response = await send();
	if (response.status === 401) {
		// A renewal in any tab replaces the cookie, so a request in flight can carry the old one.
		await exclusive(async () => {});
		if (renewedAt() >= started) response = await send();
	}
	if (response.status === 401) setSignedOut(true);
	if (!response.ok) {
		const body = await response.json().catch(() => undefined);
		throw new ApiError(
			response.status,
			body?.error?.code,
			body?.error?.fields ?? [],
			body?.error?.field,
			body?.plan,
		);
	}
	const data = await read(response);
	void renew();
	return data;
}

export function signOut(everywhere: boolean) {
	return exclusive(async () => {
		const response = await post(everywhere ? "logout-all" : "logout");
		const done = response?.status === 204 || response?.status === 401;
		if (done) setSignedOut(true);
		return done;
	});
}

/**
 * Finds a login of another tab, for example from the link in the email. It asks
 * when the window gets the focus, or when the caller starts the check.
 */
export function useSessionCheck(enabled: boolean, onReady: () => void) {
	async function check() {
		const ready = await request("stores").then(
			() => true,
			() => false,
		);
		if (ready) onReady();
		return ready;
	}
	const latest = useRef(check);
	latest.current = check;
	useEffect(() => {
		if (!enabled) return;
		const focus = () => void latest.current();
		window.addEventListener("focus", focus);
		return () => window.removeEventListener("focus", focus);
	}, [enabled]);
	return check;
}
export function useStores(enabled = true) {
	return useQuery({
		queryKey: ["my-stores"],
		enabled,
		queryFn: ({ signal }) => request<MyStores>("stores", { signal }),
	});
}

type StoreKey = Pick<Store, "organization_id" | "store_id">;
export async function openStore(
	client: QueryClient,
	{ organization_id, store_id }: StoreKey,
) {
	await request("session/store", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ organization_id, store_id }),
	});
	rememberStore(store_id);
	client.setQueriesData<MyStores>(
		{ queryKey: ["my-stores"] },
		(data) =>
			data && {
				...data,
				stores: data.stores.map((s) => ({
					...s,
					active: s.store_id === store_id,
				})),
			},
	);
}
const switchKey = ["switch-store"];
export function useSwitchStore() {
	const client = useQueryClient();
	return useMutation({
		mutationKey: switchKey,
		mutationFn: (store: StoreKey) => openStore(client, store),
	});
}
export function useSwitching() {
	return useIsMutating({ mutationKey: switchKey }) > 0;
}
