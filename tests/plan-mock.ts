// Answers of contracts/openapi/plan.yaml.
const gigabyte = 1024 ** 3;
const limits = {
	free: {
		products: 50,
		skus: 200,
		orders: 20,
		staff: 0,
		categories: 10,
		product_images: 4,
		storage_bytes: gigabyte / 5.12,
		import_rows: 20,
		import_job_rows: 20,
	},
	start: {
		products: 500,
		skus: 2000,
		orders: 500,
		staff: 2,
		categories: 50,
		product_images: 8,
		storage_bytes: 2 * gigabyte,
		import_rows: 500,
		import_job_rows: 100,
	},
	pro: {
		products: 2000,
		skus: 10000,
		orders: 2000,
		staff: 5,
		categories: 200,
		product_images: 12,
		storage_bytes: 10 * gigabyte,
		import_rows: 2000,
		import_job_rows: 100,
	},
};
type Code = keyof typeof limits;
type Metric = keyof typeof limits.free;
const names: Record<Code, [string, string, number]> = {
	free: ["Free", "Free", 0],
	start: ["Boshlang‘ich", "Начальный", 7_900_000],
	pro: ["Pro", "Pro", 14_900_000],
};
const each = ["product_images", "import_job_rows"];
const monthly = ["orders", "import_rows"];

export type PlanRequest = {
	id: string;
	plan_code: string;
	plan_version: number;
	status: string;
	contact_kind: string;
	contact: string | null;
	note: string | null;
	version: number;
	created_at: string;
	closed_at: string | null;
};
export const planRequest = (
	change: Partial<PlanRequest> = {},
): PlanRequest => ({
	id: "c1000000-0000-4000-8000-000000000001",
	plan_code: "pro",
	plan_version: 1,
	status: "submitted",
	contact_kind: "telegram",
	contact: "@rayhon",
	note: null,
	version: 1,
	created_at: "2026-12-24T07:30:00Z",
	closed_at: null,
	...change,
});

export function storePlan({
	code = "free" as Code,
	ends_at = null as string | null,
	access_until = null as string | null,
	expired = false,
	owner = true,
	enforced = true,
	used = {} as Partial<Record<Metric, number>>,
	grace = undefined as
		| { extra: number; started_at: string | null; ends_at: string | null }
		| undefined,
	version = 1,
	request = undefined as PlanRequest | undefined,
	contacts = [] as { kind: string; value: string; verified: boolean }[],
} = {}) {
	const titles = (key: Code) => ({
		code: key,
		name_uz: names[key][0],
		name_ru: names[key][1],
		price_minor: names[key][2],
		currency: "UZS",
	});
	return {
		plan: {
			...titles(code),
			version: 1,
			starts_at: "2026-12-01T00:00:00Z",
			ends_at,
			access_until,
			expired,
		},
		usage: (Object.keys(limits.free) as Metric[]).map((metric) => {
			const limit = limits[code][metric];
			const count = each.includes(metric) ? null : (used[metric] ?? 0);
			const percent = limit && count !== null ? (count * 100) / limit : 0;
			return {
				metric,
				used: count,
				limit,
				each: each.includes(metric),
				enforced,
				reset_at: monthly.includes(metric) ? "2026-12-31T19:00:00Z" : null,
				level: [100, 90, 70].find((level) => percent >= level) ?? 0,
				...(metric === "orders" && {
					grace: grace ?? { extra: 5, started_at: null, ends_at: null },
				}),
			};
		}),
		can_request: owner,
		...(owner && {
			plans: (Object.keys(limits) as Code[]).map((key) => ({
				...titles(key),
				version: key === "free" ? 1 : version,
				limits: limits[key],
			})),
			contacts,
			...(request && { request }),
		}),
	};
}
