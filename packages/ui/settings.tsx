import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, ExternalLink } from "lucide-react";
import { useState } from "react";
import { PageTabs, settingsPages } from "./admin";
import { Button, buttonVariants } from "./button";
import { cn } from "./cn";
import { useLoading } from "./loader";
import { ApiError, request, type Store } from "./session";
import { botLink, useStoreBot } from "./store-bot";
import { errors } from "./stores";

export const canEditStore = (permissions?: string[]) =>
	permissions?.includes("store.settings_update") ?? true;

const headings: Record<string, [string, string, string, string]> = {
	settings: [
		"Do‘kon",
		"Магазин",
		"Do‘kon nomi, logotipi va Telegram havolasi shu yerda.",
		"Название, логотип и ссылка Telegram.",
	],
	staff: [
		"Xodimlar",
		"Сотрудники",
		"Xodimlarni shu yerda taklif qilasiz va rollarini ko‘rasiz.",
		"Приглашайте сотрудников и смотрите их роли.",
	],
	design: [
		"Do‘kon dizayni",
		"Дизайн магазина",
		"Xaridor Telegramda ko‘radigan vitrinani shu yerda sozlaysiz.",
		"Настройте витрину, которую покупатель видит в Telegram.",
	],
	sales: [
		"Savdo holati",
		"Состояние продаж",
		"Savdoni shu yerda ochasiz, vaqtincha yopasiz va nima yetishmasligini ko‘rasiz.",
		"Здесь вы открываете продажи, временно закрываете их и видите, чего не хватает.",
	],
	terms: [
		"Savdo shartlari",
		"Условия продажи",
		"Xaridor qanday buyurtma berishi, olishi va to‘lashini shu yerda belgilaysiz.",
		"Укажите, как покупатель заказывает, получает и оплачивает.",
	],
	payments: [
		"To‘lov usullari",
		"Способы оплаты",
		"Xaridor buyurtma uchun qanday to‘lashini shu yerda sozlaysiz.",
		"Настройте, как покупатель платит за заказ.",
	],
	bot: [
		"Telegram bot",
		"Telegram-бот",
		"Do‘kon botining nomi, rasmi va matnlarini shu yerda o‘zgartirasiz.",
		"Здесь меняются название, фото и тексты бота магазина.",
	],
	plan: [
		"Tarif",
		"Тариф",
		"Hozirgi tarif, ishlatilgan limitlar va boshqa tarifga ariza shu yerda.",
		"Текущий тариф, использованные лимиты и заявка на другой тариф.",
	],
};

/** The heading and the tabs of the settings pages. */
export function SettingsHead({
	page,
	ru,
	permissions,
	waiting,
}: {
	page: string;
	ru: boolean;
	permissions?: string[];
	waiting: boolean;
}) {
	const [uz, rus, hint, hintRu] = headings[page];
	const viewer = page === "settings" && !canEditStore(permissions);
	return (
		<div className="mb-4 grid gap-4">
			<div>
				<h2 className="m-0 type-title-lg text-ink">{ru ? rus : uz}</h2>
				{!waiting && !viewer && (
					<p className="mt-1 mb-0 text-muted">{ru ? hintRu : hint}</p>
				)}
			</div>
			<PageTabs
				pages={settingsPages}
				ru={ru}
				permissions={permissions}
				waiting={waiting}
			/>
		</div>
	);
}

/** The buttons and the state at the end of a settings form. */
export function SaveBar({
	ru,
	dirty,
	valid,
	saved,
	error,
	wait,
	onReset,
}: {
	ru: boolean;
	dirty: boolean;
	valid: boolean;
	saved: boolean;
	/** A failure, or its text for the seller. */
	error?: Error | string | null;
	/** Why the form cannot be saved yet, for example an upload. */
	wait?: string;
	onReset: () => void;
}) {
	return (
		<div className="flex flex-wrap items-center gap-x-4 gap-y-2">
			<div className="flex gap-2">
				<Button
					type="submit"
					className="px-6"
					disabled={!dirty || !valid || !!wait}
				>
					{ru ? "Сохранить" : "Saqlash"}
				</Button>
				{dirty && (
					<Button variant="ghost" onClick={onReset}>
						{ru ? "Отменить" : "Bekor qilish"}
					</Button>
				)}
			</div>
			{error ? (
				<p role="alert" className="m-0 type-small text-danger">
					{(typeof error === "string" && error) ||
						(error instanceof ApiError && errors[error.status]?.[ru ? 1 : 0]) ||
						(ru ? "Не сохранено. Повторите." : "Saqlanmadi. Qayta urining.")}
				</p>
			) : saved && !dirty ? (
				<output className="type-small font-semibold text-success">
					{ru ? "Сохранено" : "Saqlandi"}
				</output>
			) : (
				dirty && (
					<output className="type-small text-muted">
						{wait
							? wait
							: valid
								? ru
									? "Есть несохранённые изменения"
									: "Saqlanmagan o‘zgarishlar bor"
								: ru
									? "Сначала исправьте ошибки"
									: "Avval xato maydonlarni to‘g‘rilang"}
					</output>
				)
			)}
		</div>
	);
}

/** Copies the link and opens it. */
export function LinkActions({
	href,
	open,
	disabled,
	ru,
}: {
	href: string;
	/** Text of the link. */
	open?: string;
	disabled?: boolean;
	ru: boolean;
}) {
	const [copied, setCopied] = useState("");
	const done = !!href && copied === href;
	return (
		<>
			<Button
				variant="secondary"
				className="min-h-(--size-tap)"
				disabled={disabled}
				onClick={() =>
					void navigator.clipboard.writeText(href).then(
						() => setCopied(href),
						() => setCopied(""),
					)
				}
			>
				{done ? (
					<Check aria-hidden="true" size={16} />
				) : (
					<Copy aria-hidden="true" size={16} />
				)}
				{done
					? ru
						? "Скопировано"
						: "Nusxalandi"
					: ru
						? "Копировать"
						: "Nusxalash"}
			</Button>
			{!disabled && (
				<a
					className={cn(
						buttonVariants({ variant: "secondary" }),
						"min-h-(--size-tap) no-underline",
					)}
					href={href}
					target="_blank"
					rel="noreferrer"
				>
					<ExternalLink aria-hidden="true" size={16} />
					{open ?? (ru ? "Открыть" : "Ochib ko‘rish")}
				</a>
			)}
		</>
	);
}

/** The values of a store without saved settings. The server uses the same ones. */
export const storefrontDefaults = {
	color: "#b83a14",
	logo: "",
	open: true,
	require_name: true,
	require_phone: true,
	product_link: "",
	/** Media ID of an uploaded logo. It takes precedence over `logo`. */
	logo_media: "",
	description: "",
	layout: "grid" as "grid" | "list",
	comment: false,
	/** Where and when buyers take their orders. */
	pickup_address: "",
	pickup_hours: "",
};
export type Storefront = typeof storefrontDefaults;
type Settings = {
	version: number;
	layers: { storefront?: Partial<Storefront> };
	/** Newer fields. The response layer is closed, but a PATCH takes them in it. */
	storefront_options?: Partial<Storefront>;
	/** Address of the saved logo. */
	logo_url?: string;
};

/** The storefront part of the store settings. A save sends all parts with the version. */
export function useStorefront(store: Store) {
	const client = useQueryClient();
	const queryKey = ["store-settings", store.store_id];
	const path = `stores/${encodeURIComponent(store.store_id)}/settings`;
	const query = useQuery({
		queryKey,
		queryFn: ({ signal }) => request<Settings>(path, { signal }),
	});
	useLoading(query.isPending);
	const values: Storefront = {
		...storefrontDefaults,
		...query.data?.layers.storefront,
		...query.data?.storefront_options,
	};
	async function save(changes: Partial<Storefront>) {
		const result = await request<Settings>(path, {
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				expected_version: query.data?.version,
				schema_version: 1,
				layers: {
					...query.data?.layers,
					storefront: { ...values, ...changes },
				},
			}),
		});
		client.setQueryData(queryKey, result);
	}
	return { query, values, logo: query.data?.logo_url || values.logo, save };
}

/** Link of one product in the store bot, else in the saved Mini App link. Empty without both. */
export function useProductLinks(store: Store, active: boolean) {
	const enabled = active && !!store.slug;
	const bot = useStoreBot(store, enabled);
	const { data } = useQuery({
		queryKey: ["store-settings", store.store_id],
		queryFn: ({ signal }) =>
			request<Settings>(
				`stores/${encodeURIComponent(store.store_id)}/settings`,
				{ signal },
			),
		enabled,
	});
	return (product: string) => {
		if (!enabled || bot.isPending || !/^[a-zA-Z0-9-]+$/.test(product))
			return "";
		const own = botLink(bot.data?.bot, store.slug, product);
		if (own && linkPattern.test(own)) return own;
		const link = data?.layers?.storefront?.product_link ?? "";
		if (!linkPattern.test(link)) return "";
		const result = link.replace(/=.*/, `=${store.slug}_${product}`);
		return linkPattern.test(result) ? result : "";
	};
}
export function useProductLink(store: Store, product: string) {
	return useProductLinks(store, !!product)(product);
}

/** The part of the draft that differs from the saved values. */
export function changed<T extends object>(saved: T, draft: Partial<T>) {
	return Object.fromEntries(
		Object.entries(draft).filter(
			([key, value]) => saved[key as keyof T] !== value,
		),
	) as Partial<T>;
}
/** The server accepts the same addresses. */
export const linkPattern =
	/^https:\/\/t\.me\/\w+(\/\w+)?\?startapp=[\w-]{1,512}$/;
