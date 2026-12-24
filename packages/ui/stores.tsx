import { Menu, Overview, type Snapshot } from "./admin";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Button } from "./button";
import { cn } from "./cn";
import { Select, controlClass, fieldLabel } from "./components";

import { NavIcon } from "./icons";
import { mayLeave } from "./leave";
import { useLoading } from "./loader";
import { ErrorState } from "./states";
import {
	ApiError,
	type Language,
	rememberStore,
	request,
	type Store,
	useStores,
	type useSwitchStore,
} from "./session";

export const errors: Record<number, [string, string]> = {
	401: ["Qayta kiring", "Войдите снова"],
	403: ["Ruxsat yo‘q", "Нет доступа"],
	409: ["Ma’lumot o‘zgardi. Yangilang", "Данные изменились. Обновите страницу"],
	422: ["Kiritilgan qiymatlarni tekshiring", "Проверьте введённые данные"],
	429: ["So‘rovlar ko‘p. Biroz kuting", "Слишком много запросов. Подождите"],
	0: ["Tarmoq ulanishini tekshiring", "Проверьте соединение"],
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
				title={
					(error instanceof ApiError && errors[error.status]?.[ru ? 1 : 0]) ||
					(ru ? "Ошибка загрузки" : "Yuklashda xato")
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
	if (!stores.length) return <CreateStore lang={lang} />;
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
	return (
		<section key={store.store_id}>
			<Dashboard store={store} lang={lang} t={t} create={create} />
		</section>
	);
}

/** Creates the own store. The server makes it the active one for the session. */
function useCreateStore() {
	const client = useQueryClient();
	// A retry after a lost answer repeats the key, so the server returns the same store.
	const sent = useRef({ name: "", key: "" });
	return useMutation({
		mutationFn: (value: string) => {
			const name = value.trim();
			if (sent.current.name !== name)
				sent.current = { name, key: crypto.randomUUID() };
			return request<{ store_id: string }>("organizations", {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"Idempotency-Key": sent.current.key,
				},
				body: JSON.stringify({ name }),
			});
		},
		onSuccess: ({ store_id }) => {
			rememberStore(store_id);
			return client.invalidateQueries({ queryKey: ["my-stores"] });
		},
		// Another tab has opened the store. The new list shows it.
		onError: (error) =>
			limited(error)
				? client.invalidateQueries({ queryKey: ["my-stores"] })
				: undefined,
	});
}
const limited = (error: Error) =>
	error instanceof ApiError && error.code === "STORE_LIMIT";
function createError(error: Error, ru: boolean) {
	if (limited(error))
		return ru
			? "Один аккаунт может открыть только один магазин. Этот аккаунт уже использовал эту возможность"
			: "Bitta hisob faqat bitta do‘kon ocha oladi. Bu hisob imkoniyatdan foydalangan";
	return (
		(error instanceof ApiError && errors[error.status]?.[ru ? 1 : 0]) ||
		(ru ? "Магазин не создан" : "Do‘kon yaratilmadi")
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
				<CreateStore lang={lang} employee />
			) : (
				<Button variant="secondary" size="block" onClick={() => setOpen(true)}>
					<NavIcon name="store" />
					{lang === "ru" ? "Открыть свой магазин" : "O‘z do‘konimni ochish"}
				</Button>
			)}
		</div>
	);
}
function CreateStore({
	lang,
	employee = false,
}: {
	lang: Language;
	employee?: boolean;
}) {
	const ru = lang === "ru";
	const [name, setName] = useState("");
	const create = useCreateStore();
	return (
		<form
			className="grid max-w-lg gap-4 rounded-md border border-divider bg-panel p-5 shadow-card"
			onSubmit={(e) => {
				e.preventDefault();
				create.mutate(name);
			}}
		>
			<strong className="type-heading">
				{ru ? "Откройте магазин" : "Do‘kon oching"}
			</strong>
			<p className="m-0 type-small text-muted">
				{employee
					? ru
						? "Это будет ваш отдельный магазин. Работа сотрудником в другом магазине сохранится."
						: "Bu sizning alohida do‘koningiz bo‘ladi. Boshqa do‘kondagi xodimligingiz saqlanadi."
					: ru
						? "У вас пока нет магазина. Если вас пригласили как сотрудника, откройте ссылку из письма."
						: "Sizda hali do‘kon yo‘q. Xodim sifatida taklif qilingan bo‘lsangiz, xatdagi havolani oching."}
			</p>
			<label className={fieldLabel}>
				<span className="text-ink">{ru ? "Название" : "Nomi"}</span>
				<input
					className={controlClass}
					name="name"
					maxLength={120}
					pattern=".*\S.*"
					required
					value={name}
					onChange={(e) => setName(e.target.value)}
				/>
			</label>
			<Button type="submit" disabled={create.isPending || create.isSuccess}>
				{ru ? "Создать магазин" : "Do‘kon yaratish"}
			</Button>
			{create.error && (
				<p role="alert" className="m-0 type-small text-danger">
					{createError(create.error, ru)}
				</p>
			)}
		</form>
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
				<Menu ru={ru} t={t} permissions={store.permissions} home={false} />
			</>
		);
	return <Overview create={create} ru={ru} data={query.data} store={store} />;
}
