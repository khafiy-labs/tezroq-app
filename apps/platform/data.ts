import { queryOptions } from "@tanstack/react-query";
import { formatMoney, moneyText } from "@tezroq/ui/format";
import { ApiError, request } from "@tezroq/ui/session";
import { createContext, useContext } from "react";

export type Day = {
	day: string;
	currency: string;
	sales_minor: string;
	orders: number;
};
export type Total = {
	currency: string;
	sales_minor: string;
	previous_sales_minor: string;
	receipts_minor: string;
	previous_receipts_minor: string;
	refunds_minor: string;
	previous_refunds_minor: string;
	orders: number;
	previous_orders: number;
};
export type Overview = {
	refreshed_at: string | null;
	until: string;
	stores: { total: number; active: number; new: number; suspended: number };
	totals: Total[];
	days: Day[];
	top: {
		store_id: string;
		name: string;
		currency: string;
		sales_minor: string;
		orders: number;
	}[];
	quiet: { store_id: string; name: string; last_order_at: string | null }[];
};
export type StoreRow = {
	store_id: string;
	name: string;
	slug: string;
	owner: string;
	currency: string;
	created_at: string | null;
	suspended_at: string | null;
	suspended_reason: string | null;
	product_limit: number | null;
	monthly_product_limit: number | null;
	products: number;
	last_order_at: string | null;
	sales_minor: string;
	orders: number;
};
export type StoreDetail = StoreRow & {
	created_products: number;
	created_products_month: number;
	until: string;
	owners: { email: string; name: string }[];
	days: Day[];
	accesses: { email: string; opened_at: string; ended_at: string }[];
};
export type Bot = {
	bot_id: string;
	username: string;
	app_url: string;
	/** False until the owner turns on the Main Mini App in BotFather. */
	has_main_app: boolean;
	synced_at: string | null;
	sync_error: string;
	/** Another service has the webhook. An older API does not send it. */
	foreign_webhook?: boolean;
	retry_at: string | null;
	/** Items that Telegram does not have yet. */
	pending: string[];
};
export type BotAnswer = {
	bot: Bot | null;
	/** Only after a disconnect. False when Telegram did not confirm the cleanup. */
	cleaned?: boolean;
};

export const periods = { today: 1, "7d": 7, "30d": 30 };
export type Period = keyof typeof periods;
export function overviewQuery(period: Period) {
	return queryOptions({
		queryKey: ["platform-overview", period],
		// The page keeps the old answer during a period change, so it carries its own length.
		queryFn: async ({ signal }) => ({
			...(await request<Overview>("platform/overview?period=" + period, {
				signal,
			})),
			length: periods[period],
		}),
	});
}

export const adminPath = import.meta.env.VITE_ADMIN_PATH ?? "/";

/** Selects the Uzbek or the Russian text. */
export type Text = (uz: string, ru: string) => string;
export const Language = createContext(false);
export function useText(): { ru: boolean; t: Text } {
	const ru = useContext(Language);
	return { ru, t: (uz, russian) => (ru ? russian : uz) };
}

export function money(minor: string, currency: string, ru: boolean) {
	return currency === "UZS"
		? formatMoney({ amount_minor: minor, currency }, ru ? "ru" : "uz")
		: `${moneyText(minor)}\u00a0${currency}`;
}
const zone = "Asia/Tashkent";
const dateFormat = new Intl.DateTimeFormat("ru-RU", {
	timeZone: zone,
	dateStyle: "short",
});
const timeFormat = new Intl.DateTimeFormat("ru-RU", {
	timeZone: zone,
	dateStyle: "short",
	timeStyle: "short",
});
export function date(value: string | null) {
	return value ? dateFormat.format(new Date(value)) : "—";
}
export function dateTime(value: string) {
	return timeFormat.format(new Date(value));
}
/** Text of a calendar day: "2026-12-23" → "23.12". */
export function dayText(day: string) {
	return `${day.slice(8)}.${day.slice(5, 7)}`;
}

export function send<T>(
	path: string,
	method = "POST",
	body?: unknown,
	/** A repeat with the same key does the work once. */
	key?: string,
) {
	return request<T>("platform/" + path, {
		method,
		headers: {
			"Content-Type": "application/json",
			...(key && { "Idempotency-Key": key }),
		},
		body: body === undefined ? undefined : JSON.stringify(body),
	});
}
export function failure(error: Error, t: Text) {
	const status = error instanceof ApiError ? error.status : -1;
	const code = error instanceof ApiError ? error.code : undefined;
	if (code === "PLAN_STALE")
		return t(
			"Ma’lumot boshqa joyda o‘zgardi. Yangi holatni ko‘rib, qayta urinib ko‘ring",
			"Данные изменились в другом месте. Проверьте новое состояние и повторите",
		);
	if (code === "PLAN_CLOSED")
		return t("Bu yozuv allaqachon tugagan", "Эта запись уже завершена");
	if (code === "PLAN_OVERLAP")
		return t(
			"Bu davrda boshqa yozuv bor. Sanalarni o‘zgartiring",
			"В этом периоде уже есть запись. Измените даты",
		);
	if (code === "IDEMPOTENCY_KEY_REUSED")
		return t(
			"Oynani yopib, qaytadan boshlang",
			"Закройте окно и начните заново",
		);
	if (status === 403) return t("Ruxsat yo‘q", "Нет доступа");
	if (status === 0)
		return t("Tarmoq ulanishini tekshiring", "Проверьте соединение");
	if (status === 404) return t("Topilmadi", "Не найдено");
	if (status === 422)
		return t("Kiritilgan qiymatni tekshiring", "Проверьте введённые данные");
	if (status === 429)
		return t(
			"So‘rovlar ko‘p. Biroz kuting",
			"Слишком много запросов. Подождите",
		);
	return t("Xato yuz berdi", "Произошла ошибка");
}
