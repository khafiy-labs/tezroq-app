import { CircleCheck, CircleMinus } from "lucide-react";
import { Overview, type Snapshot } from "./admin";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, useEffect } from "react";
import { Button } from "./button";
import { cn } from "./cn";
import { Select, controlClass, fieldLabel } from "./components";

const check = "size-4.5 accent-accent";
const checkLabel = "flex items-center gap-2 type-small font-semibold text-ink";
import { storePreviewStyle, storeTheme } from "./store-theme";
import { ErrorState } from "./states";
import {
	ApiError,
	type Language,
	rememberStore,
	request,
	type Store,
	useStores,
} from "./session";
import { useDocumentScheme } from "./storefront";

const errors: Record<number, [string, string]> = {
	401: ["Qayta kiring", "Войдите снова"],
	403: ["Ruxsat yo‘q", "Нет доступа"],
	409: ["Ma’lumot o‘zgardi. Yangilang", "Данные изменились. Обновите страницу"],
	422: ["Kiritilgan qiymatlarni tekshiring", "Проверьте введённые данные"],
	429: ["So‘rovlar ko‘p. Biroz kuting", "Слишком много запросов. Подождите"],
	0: ["Tarmoq ulanishini tekshiring", "Проверьте соединение"],
};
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
		<div className="mt-5 rounded-md border border-divider bg-panel shadow-card p-4">
			<strong className="mb-3 block type-heading">
				{lang === "ru" ? "Доступные функции" : "Do‘kon imkoniyatlari"}
			</strong>
			<label className={cn(checkLabel, "mb-3")}>
				<input
					className={check}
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
				<ul
					aria-busy={config.isPending}
					className="mt-2 mb-0 list-none rounded-md border border-divider p-0 type-table empty:hidden"
				>
					{config.data?.map(([name, on]) => (
						<li
							key={name}
							className="border-t border-divider px-3 py-2 first:border-t-0"
						>
							<span className="flex items-center gap-2">
								{on ? (
									<CircleCheck
										className="shrink-0 text-success"
										size={17}
										strokeWidth={1.8}
										role="img"
										aria-label={lang === "ru" ? "Доступно" : "Ruxsat bor"}
									/>
								) : (
									<CircleMinus
										className="shrink-0 text-muted"
										size={17}
										strokeWidth={1.8}
										role="img"
										aria-label={lang === "ru" ? "Недоступно" : "Ruxsat yo‘q"}
									/>
								)}{" "}
								{name}
							</span>
						</li>
					))}
				</ul>
			)}
		</div>
	);
}

export function StorePanel({
	lang,
	create,
}: {
	lang: Language;
	create: boolean;
}) {
	const client = useQueryClient();
	const list = useStores(lang);
	const change = useMutation({
		mutationFn: ({ organization_id, store_id }: Store) =>
			request<Store>("session/store", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ organization_id, store_id }),
			}),
		onSuccess: (_, { store_id }) => {
			rememberStore(store_id);
			client.setQueriesData<{ stores: Store[] }>(
				{ queryKey: ["my-stores"] },
				(data) =>
					data && {
						stores: data.stores.map((s) => ({
							...s,
							active: s.store_id === store_id,
						})),
					},
			);
		},
	});
	const stores = list.data?.stores ?? [];
	const selected = change.variables ?? stores.find((s) => s.active);
	if (list.error)
		return (
			<Failure error={list.error} lang={lang} retry={() => list.refetch()} />
		);
	if (list.isPending)
		return (
			<p className="text-muted">
				{lang === "ru" ? "Загрузка…" : "Yuklanmoqda…"}
			</p>
		);
	if (!stores.length) return <CreateStore lang={lang} />;
	return (
		<section className="mt-6">
			<div className="relative max-w-md lg:absolute lg:top-6 lg:end-6 xl:top-8 xl:end-8 lg:w-80 rounded-lg border border-divider bg-panel shadow-card transition-colors hover:border-accent focus-within:border-focus">
				<span
					aria-hidden="true"
					className="pointer-events-none absolute start-4 top-1/2 z-10 grid size-11 -translate-y-1/2 place-items-center rounded-md bg-accent-soft type-heading text-link"
				>
					{selected?.name.slice(0, 1).toUpperCase() ?? "–"}
				</span>
				<label htmlFor="active-store" className="block">
					<span className="pointer-events-none absolute start-18 top-3 lg:top-1.5 z-10 type-caption font-semibold text-muted">
						{lang === "ru" ? "Магазин" : "Do‘kon"}
					</span>
					<Select
						id="active-store"
						className="mt-0 h-19 lg:h-15 lg:pt-6 lg:pb-1 rounded-lg border-0 bg-transparent ps-18 pe-12 pt-7 pb-3 type-heading"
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
					</Select>
				</label>
			</div>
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

function CreateStore({ lang }: { lang: Language }) {
	const ru = lang === "ru";
	const client = useQueryClient();
	const [name, setName] = useState("");
	const create = useMutation({
		mutationFn: () =>
			request("organizations", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ name: name.trim() }),
			}),
		onSuccess: () => client.invalidateQueries({ queryKey: ["my-stores"] }),
	});
	return (
		<form
			className="grid max-w-lg gap-4 rounded-md border border-divider bg-panel p-5 shadow-card"
			onSubmit={(e) => {
				e.preventDefault();
				create.mutate();
			}}
		>
			<strong className="type-heading">
				{ru ? "Откройте магазин" : "Do‘kon oching"}
			</strong>
			<p className="m-0 type-small text-muted">
				{ru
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
					{(create.error instanceof ApiError &&
						errors[create.error.status]?.[ru ? 1 : 0]) ||
						(ru ? "Магазин не создан" : "Do‘kon yaratilmadi")}
				</p>
			)}
		</form>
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
		return (
			<p className="mt-4 text-muted">
				{lang === "ru" ? "Загрузка…" : "Yuklanmoqda…"}
			</p>
		);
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

const defaults = {
	color: "#126755",
	logo: "",
	open: false,
	require_name: true,
	require_phone: true,
	product_link: "",
};
type Settings = { version: number; layers: { storefront?: typeof defaults } };
export function Design({ lang }: { lang: Language }) {
	const ru = lang === "ru";
	const [source, setSource] = useState<{
		path: string;
		name: string;
		settings: Settings;
	}>();
	const [draft, setDraft] = useState(defaults);
	const scheme = useDocumentScheme();
	const [error, setError] = useState<Error>();
	const [busy, setBusy] = useState(false);
	const [saved, setSaved] = useState(false);
	const [loading, setLoading] = useState(true);
	useEffect(() => {
		if (!loading) return;
		const controller = new AbortController();
		const signal = controller.signal;
		async function load() {
			const { stores } = await request<{ stores: Store[] }>("stores", {
				signal,
			});
			const store = stores.find((s) => s.active);
			if (!store) throw new ApiError(403);
			const path = "stores/" + store.store_id + "/settings";
			const settings = await request<Settings>(path, { signal });
			setSource({ path, name: store.name, settings });
			setDraft(settings.layers.storefront ?? defaults);
		}
		load().catch((e) => {
			if (!signal.aborted) {
				setLoading(false);
				setError(e);
			}
		});
		return () => controller.abort();
	}, [loading]);
	if (error)
		return (
			<Failure
				error={error}
				lang={lang}
				retry={() => {
					setSource(undefined);
					setError(undefined);
					setLoading(true);
				}}
			/>
		);
	if (!source)
		return (
			<p aria-busy="true" className="mt-4 text-muted">
				…
			</p>
		);
	const { path, name, settings } = source;
	const fields = [
		["open", "Do‘kon ochiq", "Магазин открыт"],
		["require_name", "Ism majburiy", "Имя обязательно"],
		["require_phone", "Telefon majburiy", "Телефон обязателен"],
	] as const;
	const validLink =
		/^https:\/\/t\.me\/\w+(\/\w+)?\?startapp=[\w-]{1,512}$/.test(
			draft.product_link,
		);
	return (
		<section className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(18rem,0.8fr)]">
			<form
				className="rounded-md border border-divider bg-panel shadow-card p-5"
				onChange={() => setSaved(false)}
				onSubmit={async (e) => {
					e.preventDefault();
					setBusy(true);
					try {
						const result = await request<Settings>(path, {
							method: "PATCH",
							headers: { "Content-Type": "application/json" },
							body: JSON.stringify({
								expected_version: settings.version,
								schema_version: 1,
								layers: { ...settings.layers, storefront: draft },
							}),
						});
						setSource({ path, name, settings: result });
						setSaved(true);
					} catch (e) {
						setLoading(false);
						setError(e as Error);
					} finally {
						setBusy(false);
					}
				}}
			>
				<fieldset
					disabled={busy}
					className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0"
				>
					<legend className="mb-4 p-0 type-heading text-ink">{name}</legend>
					<p className="m-0">
						<label className={checkLabel}>
							{ru ? "Цвет" : "Rang"}{" "}
							<input
								className="h-10 w-14 cursor-pointer rounded-sm border border-border bg-panel p-1"
								type="color"
								value={draft.color}
								onChange={(e) => setDraft({ ...draft, color: e.target.value })}
							/>
						</label>
					</p>
					<p className="m-0">
						<label className={fieldLabel}>
							<span className="text-ink">
								{ru ? "Логотип" : "Logotip"} (HTTPS)
							</span>
							<input
								className={controlClass}
								type="url"
								maxLength={512}
								value={draft.logo}
								onChange={(e) => setDraft({ ...draft, logo: e.target.value })}
							/>
						</label>
					</p>
					{fields.map(([key, uz, rus]) => (
						<p key={key} className="m-0">
							<label className={checkLabel}>
								<input
									className={check}
									type="checkbox"
									checked={draft[key]}
									onChange={(e) =>
										setDraft({ ...draft, [key]: e.target.checked })
									}
								/>{" "}
								{ru ? rus : uz}
							</label>
						</p>
					))}
					<label className={fieldLabel}>
						<span className="text-ink">
							{ru ? "Ссылка на товар" : "Mahsulot havolasi"}
						</span>
						<input
							className={controlClass}
							type="url"
							placeholder="https://t.me/bot?startapp=..."
							value={draft.product_link}
							onChange={(e) =>
								setDraft({ ...draft, product_link: e.target.value })
							}
						/>
					</label>
					<p className="m-0">
						<Button disabled={!!draft.product_link && !validLink} type="submit">
							{ru ? "Сохранить" : "Saqlash"}
						</Button>
					</p>
					{saved && (
						<output className="type-small font-semibold text-success">
							{ru ? "Сохранено" : "Saqlandi"}
						</output>
					)}
				</fieldset>
			</form>
			<div
				style={storePreviewStyle(draft.color, scheme)}
				className="flex flex-col gap-3 rounded-lg border border-divider bg-panel shadow-card p-5 lg:sticky lg:top-24"
			>
				<h2 className="m-0 type-caption text-muted uppercase">
					{ru ? "Предпросмотр" : "Oldindan ko‘rish"}
				</h2>
				{/^https:\/\/[a-zA-Z0-9.-]+\/[a-zA-Z0-9_./-]+$/.test(draft.logo) && (
					<img
						className="rounded-sm"
						src={draft.logo}
						width={64}
						referrerPolicy="no-referrer"
						alt={name}
					/>
				)}
				<h3 className="m-0 type-heading text-ink">{name}</h3>
				<p className="m-0 type-small text-muted">
					{draft.open ? (ru ? "Открыто" : "Ochiq") : ru ? "Закрыто" : "Yopiq"}
				</p>
				{validLink && (
					<a
						className="text-link"
						href={draft.product_link}
						target="_blank"
						rel="noreferrer"
					>
						{ru ? "Товар" : "Mahsulot"}
					</a>
				)}
				<p className="m-0">
					<label className={fieldLabel}>
						<span className="text-ink">
							{ru ? "Имя" : "Ism"} {draft.require_name && "*"}
						</span>
						<input
							className={cn(controlClass, "disabled:bg-disabled")}
							required={draft.require_name}
							disabled={!draft.open}
						/>
					</label>
				</p>
				<p className="m-0">
					<label className={fieldLabel}>
						<span className="text-ink">
							{ru ? "Телефон" : "Telefon"} {draft.require_phone && "*"}
						</span>
						<input
							className={cn(controlClass, "disabled:bg-disabled")}
							type="tel"
							required={draft.require_phone}
							disabled={!draft.open}
						/>
					</label>
				</p>
				<Button size="block" disabled={!draft.open}>
					{ru ? "Оформить заказ" : "Buyurtma berish"}
				</Button>
				{storeTheme(draft.color, scheme).adjusted && (
					<p className="m-0 type-small text-muted">
						{ru
							? "Цвет немного изменён, чтобы текст читался"
							: "Rang matn o‘qilishi uchun biroz o‘zgartirildi"}
					</p>
				)}
			</div>
		</section>
	);
}
