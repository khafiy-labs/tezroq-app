import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { canOpen, Menu, Overview, type Snapshot } from "./admin";
import { buttonVariants } from "./button";
import { cn } from "./cn";
import { Select } from "./components";

import { NavIcon } from "./icons";
import { mayLeave } from "./leave";
import { useLoading } from "./loader";
import { isOwn } from "./opening/state";
import { NextStep } from "./sales-state";
import {
	ApiError,
	type Language,
	request,
	type Store,
	useStores,
	type useSwitchStore,
} from "./session";
import { canEditStore, LinkActions } from "./settings";
import { useOnboarding } from "./onboarding";
import { useSalesState } from "./sales-state";
import { ErrorState } from "./states";

export const errors: Record<number, [string, string]> = {
	401: [
		"Kirish vaqti tugadi. Qayta kiring.",
		"Время входа истекло. Войдите снова.",
	],
	403: [
		"Ruxsat yo‘q. Do‘kon egasidan so‘rang.",
		"Нет доступа. Обратитесь к владельцу магазина.",
	],
	409: [
		"Ma’lumot o‘zgardi. Sahifani yangilab, qayta urining.",
		"Данные изменились. Обновите страницу и повторите.",
	],
	422: [
		"Ma’lumot saqlanmadi. Yozganlaringizni tekshirib, tuzating.",
		"Данные не сохранены. Проверьте и исправьте введённое.",
	],
	429: [
		"Juda ko‘p urinish bo‘ldi. Biroz kutib, qayta urining.",
		"Слишком много попыток. Подождите немного и повторите.",
	],
	0: [
		"Javob kelmadi. Internetni tekshirib, qayta urining.",
		"Нет ответа. Проверьте интернет и повторите.",
	],
};
export function Failure({
	error,
	lang,
	retry,
}: {
	error: Error;
	lang: Language;
	retry: () => void;
}) {
	const ru = lang === "ru";
	return (
		<div className="mt-4 rounded-md border border-divider bg-panel">
			<ErrorState
				title={ru ? "Данные не загрузились" : "Ma’lumot yuklanmadi"}
				text={
					(error instanceof ApiError &&
						error.code === "STORE_OPENING_REQUIRED" &&
						(ru
							? "Сначала откройте магазин."
							: "Avval do‘konni ishga tushiring.")) ||
					(error instanceof ApiError && errors[error.status]?.[ru ? 1 : 0]) ||
					(ru ? "Повторите чуть позже." : "Birozdan keyin qayta urining.")
				}
				retry={ru ? "Повторить" : "Qayta urinish"}
				onRetry={retry}
			/>
		</div>
	);
}

/** Shows the active store in the header. Only an account that already has more stores can switch here. */
export function StoreSwitch({
	stores,
	change,
	lang,
}: {
	stores?: Store[];
	change: ReturnType<typeof useSwitchStore>;
	lang: Language;
}) {
	const label = lang === "ru" ? "Магазин" : "Do‘kon";
	const box = "flex h-(--size-tap) min-w-0 items-center";
	// On a narrow screen the store gives its room to the page name.
	const wide = "min-w-20 max-w-60 flex-1 max-md:max-w-none";
	if (!stores) return <span className={cn(box, wide)} />;
	const [only] = stores;
	if (!only) return null;
	const active = stores.find((s) => s.active);
	const icon = (
		<span className="pointer-events-none grid size-7 shrink-0 place-items-center rounded-sm bg-accent-soft text-link">
			<NavIcon name="store" />
		</span>
	);
	if (stores.length === 1 && only.active)
		return (
			<span
				className={cn(
					box,
					"min-w-0 max-w-60 gap-2 type-small font-semibold text-ink shrink-[999]",
				)}
			>
				<span className="hidden md:inline-flex">{icon}</span>
				<span className="sr-only">{label}: </span>
				<span className="truncate">{only.name}</span>
			</span>
		);
	const selected = change.isPending
		? change.variables.store_id
		: active?.store_id;
	return (
		<label htmlFor="active-store" className={cn(box, wide, "relative")}>
			<span className="sr-only">{label}</span>
			<span aria-hidden="true" className="absolute start-3 z-10 max-lg:hidden">
				{icon}
			</span>
			<span className="min-w-0 flex-1">
				<Select
					id="active-store"
					className="overflow-clip! h-(--size-tap) items-center rounded-sm py-0 ps-10 pe-9 type-small font-semibold [overflow-clip-margin:content-box] hover:bg-accent-soft max-lg:ps-3 max-lg:pe-8"
					disabled={change.isPending}
					value={selected ?? ""}
					onChange={(e) => {
						const next = stores.find((s) => s.store_id === e.target.value);
						if (!next) return;
						void mayLeave().then((leave) => {
							if (leave) change.mutate(next);
						});
					}}
				>
					<option disabled value="">
						{lang === "ru" ? "Выберите магазин" : "Do‘konni tanlang"}
					</option>
					{stores.map((s) => (
						<option key={s.store_id} value={s.store_id}>
							{s.name}
						</option>
					))}
				</Select>
			</span>
		</label>
	);
}

export function StorePanel({
	lang,
	t,
	create,
	switching,
}: {
	lang: Language;
	t: Record<string, string>;
	create: boolean;
	switching: boolean;
}) {
	const list = useStores();
	if (list.error)
		return (
			<Failure error={list.error} lang={lang} retry={() => list.refetch()} />
		);
	if (list.isPending) return null;
	const { stores } = list.data;
	const store = stores.find((s) => s.active);
	if (switching || !stores.length) return null;
	if (!store)
		return (
			<p className="text-muted">
				{lang === "ru"
					? "Выберите магазин вверху страницы."
					: "Sahifa tepasida do‘konni tanlang."}
			</p>
		);
	const editable = canEditStore(store.permissions);
	return (
		<section key={store.store_id}>
			{editable && !create && <NextStep store={store} ru={lang === "ru"} />}
			<Dashboard store={store} lang={lang} t={t} create={create} />
		</section>
	);
}

/** Lets an employee without an own store open one. */
export function OwnStore({
	stores,
	lang,
}: {
	stores: Store[];
	lang: Language;
}) {
	const employee = stores.some((s) => s.role && s.role !== "owner");
	if (stores.some(isOwn) || !employee) return null;
	return (
		<Link
			to="/open"
			className={cn(
				buttonVariants({ variant: "secondary", size: "block" }),
				"mb-4 no-underline",
			)}
		>
			<NavIcon name="store" />
			{lang === "ru" ? "Открыть свой магазин" : "O‘z do‘konimni ochish"}
		</Link>
	);
}
function Dashboard({
	store,
	lang,
	t,
	create,
}: {
	store: Store;
	lang: Language;
	t: Record<string, string>;
	create: boolean;
}) {
	const query = useQuery({
		queryKey: ["dashboard", store.organization_id, store.store_id, lang],
		queryFn: ({ signal }) =>
			request<Snapshot>(
				"stores/" + encodeURIComponent(store.store_id) + "/dashboard",
				{ signal },
			),
		placeholderData: (old) => old,
	});
	useLoading(query.isPending);
	if (query.isPending) return null;
	if (query.error)
		return (
			<div>
				<Failure
					error={query.error}
					lang={lang}
					retry={() => query.refetch()}
				/>
			</div>
		);
	const ru = lang === "ru";
	const { orders, finance, stock } = query.data;
	// Without any figures to show, the main page leads to the pages that open.
	if (!create && !orders && !finance && !stock)
		return (
			<>
				<p className="m-0 type-small text-muted">
					{ru
						? "Нет доступа к показателям магазина. Вам доступны эти разделы:"
						: "Do‘kon ko‘rsatkichlarini ko‘rishga ruxsat yo‘q. Sizga ochiq bo‘limlar:"}
				</p>
				<Menu
					ru={ru}
					t={t}
					permissions={store.permissions}
					hidden={store.hidden_sections}
					home={false}
				/>
			</>
		);
	return (
		<>
			{!create &&
				store.role === "owner" &&
				!store.support_until &&
				store.setup === "done" &&
				store.launched &&
				query.data.has_orders === false && <FirstSale store={store} ru={ru} />}
			<Overview create={create} ru={ru} data={query.data} store={store} />
		</>
	);
}

function FirstSale({ store, ru }: { store: Store; ru: boolean }) {
	const sales = useSalesState(store);
	const state = useOnboarding(store);
	if (sales.data?.state !== "live" || state.isPending || state.error)
		return null;
	const link = state.data?.public_url;
	return (
		<section className="my-4 grid gap-3 rounded-md border border-divider bg-panel p-4">
			<h2 className="m-0 type-heading">
				{ru ? "До первого заказа" : "Birinchi buyurtmagacha"}
			</h2>
			<p className="m-0 type-small text-muted">
				{ru
					? "Магазин открыт. Поделитесь ссылкой с покупателями и добавьте другие товары."
					: "Do‘kon ochiq. Havolani xaridorlarga ulashing va boshqa mahsulotlarni qo‘shing."}
			</p>
			{link ? (
				<div className="grid gap-2">
					<span className="break-all type-small text-muted">{link}</span>
					<div className="flex flex-wrap gap-2">
						<LinkActions
							href={link}
							ru={ru}
							open={ru ? "Открыть магазин" : "Do‘konni ochish"}
						/>
						<a
							className={cn(
								buttonVariants({ variant: "secondary" }),
								"no-underline",
							)}
							href={`https://t.me/share/url?url=${encodeURIComponent(link)}`}
							target="_blank"
							rel="noreferrer"
						>
							{ru ? "Поделиться" : "Telegramda ulashish"}
						</a>
					</div>
				</div>
			) : (
				<Link to="/bot" className="text-link type-small">
					{ru ? "Проверить бота" : "Botni tekshirish"}
				</Link>
			)}
			<div className="flex flex-wrap gap-2">
				{store.permissions?.includes("catalog.write") && (
					<Link
						to="/products/new"
						className={cn(
							buttonVariants({ variant: "secondary" }),
							"no-underline",
						)}
					>
						{ru ? "Добавить товар" : "Mahsulot qo‘shish"}
					</Link>
				)}
				{canOpen("orders", store.permissions) && (
					<Link
						to="/orders"
						className={cn(
							buttonVariants({ variant: "secondary" }),
							"no-underline",
						)}
					>
						{ru ? "К заказам" : "Buyurtmalarga o‘tish"}
					</Link>
				)}
				{sales.data.accepts.inquiries &&
					canOpen("messages", store.permissions) && (
						<Link
							to="/messages"
							className={cn(
								buttonVariants({ variant: "secondary" }),
								"no-underline",
							)}
						>
							{ru ? "К сообщениям" : "Xabarlarga o‘tish"}
						</Link>
					)}
			</div>
		</section>
	);
}
