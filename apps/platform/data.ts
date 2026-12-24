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
	retry_at: string | null;
	/** Items that Telegram does not have yet. */
	pending: string[];
};
type BotTexts = Record<
	| "name_uz"
	| "name_ru"
	| "short_uz"
	| "short_ru"
	| "description_uz"
	| "description_ru"
	| "menu_text",
	string
>;
/** A bot that is not connected yet, and what the store data gives it. */
export type BotPreview = {
	username: string;
	/** This store already has the bot, so only the token changes. */
	connected: boolean;
	/** The bot worked before. The API then needs a confirmation. */
	in_use: boolean;
	has_webhook: boolean;
	current: BotTexts & { has_photo: boolean };
	defaults: BotTexts & {
		photo: "logo" | "initials" | "";
		photo_url: string;
	};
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

export function send<T>(path: string, method = "POST", body?: unknown) {
	return request<T>("platform/" + path, {
		method,
		headers: { "Content-Type": "application/json" },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
}
export function failure(error: Error, t: Text) {
	const status = error instanceof ApiError ? error.status : -1;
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
