import { Overview, type Snapshot } from "./admin";
import {
	QueryClient,
	QueryClientProvider,
	useMutation,
	useQuery,
} from "@tanstack/react-query";
import { useState } from "react";

type Language = "uz-Latn" | "ru";
type Store = {
	organization_id: string;
	store_id: string;
	active: boolean;
	name: string;
};
const errors: Record<number, [string, string]> = {
	401: ["Qayta kiring", "Войдите снова"],
	403: ["Ruxsat yo‘q", "Нет доступа"],
	409: ["Ma’lumot o‘zgardi. Yangilang", "Данные изменились. Обновите страницу"],
	422: ["Kiritilgan qiymatlarni tekshiring", "Проверьте введённые данные"],
	429: ["So‘rovlar ko‘p. Biroz kuting", "Слишком много запросов. Подождите"],
	0: ["Tarmoq ulanishini tekshiring", "Проверьте соединение"],
};
class ApiError extends Error {
	constructor(readonly status: number) {
		super();
	}
}
async function request<T>(path: string, init: RequestInit): Promise<T> {
	const response = await fetch("/api/v1/" + path, {
		cache: "no-store",
		...init,
	}).catch(() => {
		throw new ApiError(0);
	});
	if (!response.ok) throw new ApiError(response.status);
	return response.json();
}
function Failure({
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
		<div role="alert">
			{(error instanceof ApiError && errors[error.status]?.[ru ? 1 : 0]) ||
				(ru ? "Ошибка загрузки" : "Yuklashda xato")}{" "}
			<button type="button" onClick={retry}>
				{ru ? "Повторить" : "Qayta urinish"}
			</button>
		</div>
	);
}

function Settings({ store, lang }: { store: Store; lang: Language }) {
	const [enabledOnly, setEnabledOnly] = useState(false);
	const config = useQuery({
		queryKey: [
			"effective-config",
			store.organization_id,
			store.store_id,
			lang,
			{ enabledOnly },
		],
		queryFn: async ({ signal }) => {
			const data = await request<{ capabilities: Record<string, boolean> }>(
				`stores/${encodeURIComponent(store.store_id)}/effective-config`,
				{ signal, headers: { "Accept-Language": lang } },
			);
			return Object.entries(data.capabilities).filter(
				([, enabled]) => !enabledOnly || enabled,
			);
		},
	});
	return (
		<>
			<label>
				<input
					type="checkbox"
					checked={enabledOnly}
					onChange={(e) => setEnabledOnly(e.target.checked)}
				/>
				{lang === "ru" ? "Только доступные" : "Faqat ruxsat etilganlar"}
			</label>
			{config.error ? (
				<Failure
					lang={lang}
					error={config.error}
					retry={() => config.refetch()}
				/>
			) : (
				<ul aria-busy={config.isPending}>
					{config.data?.map(([name, on]) => (
						<li key={name}>
							{name} · {on ? "✓" : "−"}
						</li>
					))}
				</ul>
			)}
		</>
	);
}

function Stores({ lang, create }: { lang: Language; create: boolean }) {
	const list = useQuery({
		queryKey: ["my-stores", lang],
		queryFn: ({ signal }) =>
			request<{ stores: Store[] }>("stores", {
				signal,
				headers: { "Accept-Language": lang },
			}),
	});
	const change = useMutation({
		mutationFn: ({ organization_id, store_id }: Store) =>
			request<Store>("session/store", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ organization_id, store_id }),
			}),
	});
	const stores = list.data?.stores ?? [];
	const selected = change.variables ?? stores.find((s) => s.active);
	if (list.error)
		return (
			<Failure error={list.error} lang={lang} retry={() => list.refetch()} />
		);
	if (!stores.length) return null;
	return (
		<section>
			<label>
				{lang === "ru" ? "Магазин" : "Do‘kon"}{" "}
				<select
					disabled={change.isPending}
					value={selected?.store_id ?? ""}
					onChange={(e) => {
						const next = stores.find((s) => s.store_id === e.target.value);
						if (next) change.mutate(next);
					}}
				>
					<option disabled value="">
						—
					</option>
					{stores.map((s) => (
						<option key={s.store_id} value={s.store_id}>
							{s.name}
						</option>
					))}
				</select>
			</label>
			{change.error ? (
				<Failure
					error={change.error}
					lang={lang}
					retry={() => change.mutate(change.variables)}
				/>
			) : (
				selected &&
				!change.isPending && (
					<>
						<Dashboard
							key={selected.store_id}
							store={selected}
							lang={lang}
							create={create}
						/>
						{!create && (
							<Settings key={selected.store_id} store={selected} lang={lang} />
						)}
					</>
				)
			)}
		</section>
	);
}

export function StorePanel({
	lang,
	create,
}: {
	lang: Language;
	create: boolean;
}) {
	const [client] = useState(
		() =>
			new QueryClient({
				defaultOptions: {
					queries: { retry: false, gcTime: 0, refetchOnWindowFocus: false },
				},
			}),
	);
	return (
		<QueryClientProvider client={client}>
			<Stores lang={lang} create={create} />
		</QueryClientProvider>
	);
}
function Dashboard({
	store,
	lang,
	create,
}: {
	store: Store;
	lang: Language;
	create: boolean;
}) {
	const query = useQuery({
		queryKey: ["dashboard", store.organization_id, store.store_id, lang],
		queryFn: ({ signal }) =>
			request<Snapshot>(
				"stores/" + encodeURIComponent(store.store_id) + "/dashboard",
				{ signal },
			),
	});
	if (query.isPending)
		return <p>{lang === "ru" ? "Загрузка…" : "Yuklanmoqda…"}</p>;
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
	return <Overview create={create} ru={lang === "ru"} data={query.data} />;
}
