import { useQuery } from "@tanstack/react-query";
import { createContext } from "react";
import type { KeptRequest } from "../product-save";
import { request, type Store } from "../session";
import type { DraftOf } from "./draft";

export type Industry =
	| "clothing"
	| "confectionery"
	| "cosmetics"
	| "flowers"
	| "furniture"
	| "other";
/** Only what the owner selected. A missing answer is not a choice. */
export type Answers = {
	industry?: Industry;
	preparation?: "ready" | "made" | "both";
	variants?: boolean;
	date?: boolean;
	purchase?: "self" | "quote" | "both";
};
export type Purchase = NonNullable<Answers["purchase"]>;

/** The steps of the flow, in order. Each one is a page: /open/{key}. */
export const stepKeys = ["store", "product", "sales", "telegram"] as const;
export type StepKey = (typeof stepKeys)[number];
/** The server finds the state in the data of the store. */
export type SetupStep = {
	key: StepKey;
	ready: boolean;
	/** Codes of what is missing. */
	issues: string[];
	/** The product that the product step continues with. */
	product_id?: string;
};
/** Answer of contracts/openapi/setup.yaml. */
export type Setup = {
	version: number;
	answers: Answers;
	completed_at: string | null;
	/** The first launch. A launched store never comes back to the flow. */
	launched_at: string | null;
	/** Where the owner continues. Null after the launch. */
	step: StepKey | null;
	steps: SetupStep[];
};

/** What each step gets from opening.tsx. */
export type StepProps = {
	store: Store;
	setup: Setup;
	ru: boolean;
	/** Reads the steps again. The flow leaves for the success screen after a launch. */
	refresh: () => Promise<Setup | undefined>;
	/** Opens the next page when the server says that this step is ready, else gives false. */
	next: () => Promise<boolean>;
};

export const setupKey = (id: string) => ["store-setup", id];
const setupPath = (id: string) => `stores/${encodeURIComponent(id)}/setup`;
export function useSetup(id: string, enabled: boolean) {
	return useQuery({
		queryKey: setupKey(id),
		queryFn: ({ signal }) => request<Setup>(setupPath(id), { signal }),
		enabled,
		// The answers of another device must not replace the open form.
		refetchOnWindowFocus: false,
	});
}

const json = (method: string, body: unknown, headers?: HeadersInit) => ({
	method,
	headers: { "Content-Type": "application/json", ...headers },
	body: JSON.stringify(body),
});
/** The language of the names of the starter categories. */
const localeOf = (ru: boolean) => (ru ? "ru" : "uz-Latn");
/** A retry with the same key and body returns the same store, also in the other language. */
export const createStore = (
	body: { name: string; industry: Industry },
	key: string,
	ru: boolean,
) =>
	request<{ store_id: string }>(
		"organizations",
		json("POST", { ...body, locale: localeOf(ru) }, { "Idempotency-Key": key }),
	);
export const renameStore = (id: string, name: string) =>
	request("store", json("PATCH", { name, expected_store_id: id }));
export const saveAnswers = (
	id: string,
	version: number,
	answers: Answers,
	ru: boolean,
) =>
	request<Setup>(
		setupPath(id),
		json("PUT", { expected_version: version, answers, locale: localeOf(ru) }),
	);
export const finishAnswers = (id: string, version: number) =>
	request<Setup>(
		`${setupPath(id)}/finish`,
		json("POST", { expected_version: version }),
	);

/** The temporary access of a platform admin is not an own store. */
export const isOwn = (store: Store) =>
	store.role === "owner" && !store.support_until;
/** An own store that never opened. An older API does not send `launched`. */
export const isDraft = (store: Store) =>
	isOwn(store) && store.launched === false;

/** The pages of the panel that a step of the flow replaces for a draft. */
const replaced: Record<string, string> = {
	home: "/open",
	"product-new": "/open/product",
	terms: "/open/sales",
	bot: "/open/telegram",
	sales: "/open/telegram",
};
/** Where this page sends the seller, or undefined when it can open. */
export function redirectOf(page: string, path: string, stores: Store[]) {
	const active = stores.find((store) => store.active);
	const draft = !!active && isDraft(active);
	if (page === "open") {
		const done = path === "/open/done" && !!active && isOwn(active);
		return draft || done || !stores.some(isOwn) ? undefined : "/";
	}
	if (page === "sign-in" || page === "invite") return undefined;
	if (!stores.length) return "/open";
	return draft ? (replaced[page] ?? "/open") : undefined;
}

/** Set while a step of the flow shows a page of the panel. A save calls it. */
export const StepSaved = createContext<(() => void) | undefined>(undefined);

/** The product form reads and keeps its typed values here while it is a step. */
export const StepProduct = createContext<
	| (DraftOf<"product"> & {
			/** Adds the key or the ID of the product to the typed values. */
			keep: (typed: DraftOf<"product">["value"]) => void;
			request: KeptRequest;
			remove: () => Promise<void>;
	  })
	| undefined
>(undefined);
