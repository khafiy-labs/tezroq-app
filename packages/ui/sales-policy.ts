import { useQuery } from "@tanstack/react-query";
import { request, type Store } from "./session";

export const ways = ["pickup", "delivery"] as const;
export type Way = (typeof ways)[number];
export type Method = "cash" | "transfer" | "click";
export type Timing = "receipt" | "advance" | "full";
export type Rule = {
	method: Method;
	timing: Timing;
	/** An advance has a percent or a fixed amount in tiyin. */
	percent?: number | null;
	amount_minor?: string | null;
	fulfillments: Way[];
};
export type Deadlines = {
	cash_hold_minutes: number;
	transfer_minutes: number;
	receipt_review_minutes: number;
	quote_minutes: number;
	individual_payment_minutes: number;
	pickup_minutes: number;
};
export const defaultDeadlines: Deadlines = {
	cash_hold_minutes: 1440,
	transfer_minutes: 15,
	receipt_review_minutes: 1440,
	quote_minutes: 4320,
	individual_payment_minutes: 1440,
	pickup_minutes: 2880,
};
export type Terms = {
	path: "" | "direct" | "quote";
	consultation: boolean;
	pickup: boolean;
	delivery: boolean;
	payments: Rule[];
	deadlines?: Deadlines;
};
type Issue = { code: string; path: string };
type Policy = { version: number; terms: Terms; issues: Issue[] };
/** Answer of contracts/openapi/policy.yaml. */
export type SalesPolicy = {
	/** The latest version. The next edit must expect it. */
	version: number;
	/** What the checkout follows. Null means the default terms. */
	active: Policy | null;
	/** The latest version when it is not active. */
	draft: Policy | null;
	open_offers?: { id: string; valid_until: string }[] | null;
	/** What the store can offer now. */
	choices: {
		delivery: boolean;
		delivery_rate?: {
			kind: "unset" | "flat" | "advanced";
			revision: string;
			amount_minor?: string;
		};
		payments: {
			method: Method;
			on_receipt: boolean;
			prepaid: boolean;
			/** Why the method cannot take money yet. */
			issue: string;
		}[];
	};
};

export const policyKey = (id: string) => ["sales-policy-v2", id];
export const policyPath = (id: string) =>
	`stores/${encodeURIComponent(id)}/sales-policy/v2`;
export function useSalesPolicy(store: Store, enabled = true) {
	return useQuery({
		queryKey: policyKey(store.store_id),
		queryFn: ({ signal }) =>
			request<SalesPolicy>(policyPath(store.store_id), { signal }),
		enabled,
	});
}
