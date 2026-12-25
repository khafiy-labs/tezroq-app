import { queryOptions } from "@tanstack/react-query";
import type { Tone } from "@tezroq/ui/components";
import { request } from "@tezroq/ui/session";

type Text = [uz: string, ru: string];
export type PlanVersion = {
	version: number;
	price_minor: number;
	currency: string;
	limits: Record<string, number | boolean>;
	/** Stores that use this version now. */
	stores: number;
	/** Only a draft has a revision. */
	revision: string | null;
	created_at: string;
	created_by: string;
	published_at: string | null;
	published_by: string;
};
export type Plan = {
	code: string;
	name_uz: string;
	name_ru: string;
	versions: PlanVersion[];
};
export type Catalog = {
	metrics: {
		code: string;
		kind: "limit" | "feature";
		monthly: boolean;
		ceiling: number | null;
	}[];
	plans: Plan[];
};
export type PlanStats = {
	plans: {
		code: string;
		stores: number;
		trials: number;
		granted: number;
		nominal_minor: number;
	}[];
	limits: {
		metric: string;
		mode: "off" | "shadow" | "enforce";
		refused: number;
	}[];
	open_requests: number;
	support_minutes: number;
	drift: number;
};
export type RequestStatus =
	| "submitted"
	| "contacting"
	| "activated"
	| "rejected"
	| "cancelled";
export type PlanRequest = {
	id: string;
	store_id: string;
	store_name: string;
	status: RequestStatus;
	plan_code: string;
	plan_version: number;
	current_plan: string | null;
	contact_kind: "telegram" | "phone" | "email";
	contact_verified: boolean;
	version: number;
	created_at: string;
	closed_at: string | null;
};
export type PlanRequestDetail = PlanRequest & {
	requester: string;
	contact: string | null;
	note: string | null;
	reason: string | null;
	decided_by: string;
};
export type Grant = {
	id: string;
	plan_code: string;
	plan_version: number;
	starts_at: string;
	ends_at: string | null;
	access_until: string | null;
	trial: boolean;
	reason: string;
	change_reason: string | null;
	actor: string;
	version: number;
	created_at: string;
};
export type Override = {
	id: string;
	metric: string;
	amount: number;
	starts_at: string;
	ends_at: string;
	reason: string;
	change_reason: string | null;
	actor: string;
	version: number;
	created_at: string;
};
export type StorePlan = {
	at: string;
	plan: {
		code: string;
		version: number;
		grant_id: string | null;
		starts_at: string | null;
		ends_at: string | null;
		access_until: string | null;
		trial: boolean;
	} | null;
	usage: {
		metric: string;
		limit: number | null;
		used: number | null;
		monthly: boolean;
		ceiling: number;
	}[];
	grants: Grant[];
	overrides: Override[];
	audit: {
		id: string;
		action: string;
		resource: string;
		diff: Record<string, { before: unknown; after: unknown }>;
		actor: string;
		created_at: string;
	}[];
};

export const statuses: Record<RequestStatus, { name: Text; tone: Tone }> = {
	submitted: { name: ["Yangi", "Новая"], tone: "warning" },
	contacting: { name: ["Bog‘lanilmoqda", "Связываемся"], tone: "info" },
	activated: { name: ["Tarif berildi", "Тариф выдан"], tone: "success" },
	rejected: { name: ["Rad etildi", "Отклонена"], tone: "danger" },
	cancelled: { name: ["Bekor qilingan", "Отменена"], tone: "neutral" },
};

/** False for a platform admin without the plan permission. */
export const meQuery = queryOptions({
	queryKey: ["platform-me"],
	queryFn: ({ signal }) =>
		request<{ manages_plans?: boolean }>("platform/me", { signal }),
});
export const planStatsQuery = queryOptions({
	queryKey: ["platform-plan-stats"],
	queryFn: ({ signal }) =>
		request<PlanStats>("platform/plan-stats", { signal }),
});
export const catalogQuery = queryOptions({
	queryKey: ["platform-plans"],
	queryFn: ({ signal }) => request<Catalog>("platform/plans", { signal }),
});
export const storePlanQuery = (id: string) =>
	queryOptions({
		queryKey: ["platform-store-plan", id],
		queryFn: ({ signal }) =>
			request<StorePlan>(`platform/stores/${encodeURIComponent(id)}/plan`, {
				signal,
			}),
	});

export function planName(
	plans: Plan[] | undefined,
	code: string | null,
	ru: boolean,
) {
	const plan = plans?.find((p) => p.code === code);
	return plan ? (ru ? plan.name_ru : plan.name_uz) : (code ?? "—");
}

/** The calendar day in Tashkent, where the plans start and end. */
export const planDay = (days = 0) =>
	new Date(Date.now() + days * 86_400_000).toLocaleDateString("sv", {
		timeZone: "Asia/Tashkent",
	});
export const dayStart = (day: string) => `${day}T00:00:00+05:00`;
export const dayEnd = (day: string) => `${day}T23:59:59+05:00`;
