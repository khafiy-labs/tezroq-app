import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Menu, Overview, type Snapshot } from "./admin";
import { Button } from "./button";
import { cn } from "./cn";
import { Select } from "./components";

import { NavIcon } from "./icons";
import { OnboardingGate } from "./onboarding";
import { mayLeave } from "./leave";
import { useLoading } from "./loader";
import { NextStep } from "./sales-state";
import {
	ApiError,
	type Language,
	request,
	type Store,
	useStores,
	type useSwitchStore,
} from "./session";
import { canEditStore } from "./settings";
import { ErrorState } from "./states";
import { StoreSetup } from "./store-setup";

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
	if (!stores.length) return <StoreSetup ru={lang === "ru"} />;
	const store = stores.find((s) => s.active);
	if (switching) return null;
	if (!store)
		return (
			<p className="text-muted">
				{lang === "ru"
					? "Выберите магазин вверху страницы."
					: "Sahifa tepasida do‘konni tanlang."}
			</p>
		);
	const editable = canEditStore(store.permissions);
	if (store.setup === "pending" && editable && !create)
		return <StoreSetup key={store.store_id} ru={lang === "ru"} store={store} />;
	return (
		<OnboardingGate key={store.store_id} store={store} ru={lang === "ru"}>
			<section key={store.store_id}>
				{editable && !create && <NextStep store={store} ru={lang === "ru"} />}
				<Dashboard store={store} lang={lang} t={t} create={create} />
			</section>
		</OnboardingGate>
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
	const [open, setOpen] = useState(false);
	// The temporary access of a platform admin is not an own store.
	const owner = stores.some((s) => s.role === "owner" && !s.support_until);
	const employee = stores.some((s) => s.role && s.role !== "owner");
	if (owner || !employee) return null;
	return (
		<div className="mb-4">
			{open ? (
				<StoreSetup ru={lang === "ru"} employee />
			) : (
				<Button variant="secondary" size="block" onClick={() => setOpen(true)}>
					<NavIcon name="store" />
					{lang === "ru" ? "Открыть свой магазин" : "O‘z do‘konimni ochish"}
				</Button>
			)}
		</div>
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
	return <Overview create={create} ru={ru} data={query.data} store={store} />;
}
