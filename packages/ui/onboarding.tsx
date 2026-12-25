import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "./button";
import { cn } from "./cn";
import { controlClass, FormField } from "./components";
import { useSalesState } from "./sales-state";
import { ApiError, type MyStores, request, type Store } from "./session";

type State = {
	enabled: boolean;
	required: boolean;
	domain: string;
	slug: string;
	suggested: string;
	address_set: boolean;
	complete: boolean;
	skipped: boolean;
	available?: boolean;
	availability?: "invalid" | "taken" | "available";
	alternatives: string[];
	bot_username?: string;
	bot_ready: boolean;
	main_app: boolean;
	public_url?: string;
};
const t = (ru: boolean, uz: string, russian: string) => (ru ? russian : uz);
const key = (s: Store) => ["store-onboarding", s.store_id];
const path = (s: Store) =>
	`stores/${encodeURIComponent(s.store_id)}/onboarding`;
const owner = (s: Store) => s.role === "owner" && !s.support_until;
const valid = (v: string) =>
	/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(v) && !v.includes("--");
const claim = (s: Store, slug: string) =>
	request<State>(path(s), {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ action: "claim", slug }),
	});
export function useOnboarding(s: Store, enabled = true) {
	return useQuery({
		queryKey: key(s),
		queryFn: ({ signal }) => request<State>(path(s), { signal }),
		enabled: enabled && owner(s),
		retry: false,
	});
}
function addressProblem(e: unknown, ru: boolean) {
	const code = e instanceof ApiError ? e.code : undefined;
	if (code === "ADDRESS_TAKEN")
		return t(
			ru,
			"Bu manzilni hozirgina boshqa do‘kon oldi. Boshqasini yozing.",
			"Этот адрес только что занял другой магазин. Введите другой.",
		);
	if (code === "ADDRESS_LOCKED")
		return t(
			ru,
			"Manzil boshqa oynada saqlandi. Holatni yangilang.",
			"Адрес сохранён в другом окне. Обновите состояние.",
		);
	return t(
		ru,
		"Saqlanmadi. Yozganingiz shu sahifada turibdi, qayta urining.",
		"Не сохранено. Введённое осталось на странице, повторите.",
	);
}
/** Selects and saves the address of the store. It is not a part of another form. */
export function Address({
	store,
	state,
	ru,
	typed,
	name,
	onType,
}: {
	store: Store;
	state: State;
	ru: boolean;
	/** The address that the owner typed in an earlier visit. */
	typed?: string;
	/** Unsaved name of the store during the first step. */
	name?: string;
	/** Gets each change, and undefined after the save. */
	onType?: (slug: string | undefined) => void;
}) {
	const client = useQueryClient();
	const [slug, setSlug] = useState(typed ?? state.suggested);
	const [checked, setChecked] = useState(slug);
	const [manual, setManual] = useState(typed !== undefined);
	const [checkedName, setCheckedName] = useState(name?.trim() ?? "");
	const hint = name?.trim() ?? "";
	useEffect(() => {
		const timer = setTimeout(() => setCheckedName(hint), 300);
		return () => clearTimeout(timer);
	}, [hint]);
	const hintParams =
		checkedName && checkedName !== store.name
			? `name=${encodeURIComponent(checkedName)}`
			: "";
	const suggested = useQuery({
		queryKey: [...key(store), "name", checkedName],
		queryFn: ({ signal }) =>
			request<State>(`${path(store)}?${hintParams}`, { signal }),
		enabled:
			state.enabled &&
			!state.address_set &&
			!manual &&
			!!hintParams &&
			checkedName === hint,
		retry: false,
	});
	useEffect(() => {
		if (manual || state.address_set || checkedName !== hint) return;
		if (suggested.data?.suggested) setSlug(suggested.data.suggested);
		else if (!hintParams) setSlug(state.suggested);
	}, [
		manual,
		state.address_set,
		state.suggested,
		suggested.data,
		checkedName,
		hint,
		hintParams,
	]);

	const [copied, setCopied] = useState(false);
	const sales = useSalesState(store, state.address_set);
	const ready =
		state.bot_ready &&
		!store.suspended_reason &&
		(sales.data?.state === "live" || sales.data?.state === "inquiries_only");

	useEffect(() => {
		const timer = setTimeout(() => setChecked(slug), 350);
		return () => clearTimeout(timer);
	}, [slug]);
	const check = useQuery({
		queryKey: [...key(store), "check", checked, hintParams],
		queryFn: ({ signal }) =>
			request<State>(
				`${path(store)}?slug=${encodeURIComponent(checked)}${hintParams ? "&" + hintParams : ""}`,
				{
					signal,
				},
			),
		enabled: !!slug && !state.address_set && slug === checked,
		retry: false,
	});
	const save = useMutation({
		mutationFn: () => claim(store, slug),
		onSuccess: async (result) => {
			client.setQueryData(key(store), result);
			void client.invalidateQueries({ queryKey: ["store", store.store_id] });
			client.setQueriesData<MyStores>(
				{ queryKey: ["my-stores"] },
				(old) =>
					old && {
						...old,
						stores: old.stores.map((s) =>
							s.store_id === store.store_id ? { ...s, slug: result.slug } : s,
						),
					},
			);
			onType?.(undefined);
		},
		onError: () => {
			void client.invalidateQueries({ queryKey: key(store) });
		},
	});
	const update = (v: string) => {
		setManual(true);
		setSlug(v.toLowerCase());
		setCopied(false);
		save.reset();
		onType?.(v.toLowerCase());
	};
	const value = state.address_set ? state.slug : slug;
	const url = `https://${value}.${state.domain}`;
	const pending =
		slug !== checked ||
		check.isFetching ||
		(!manual && (checkedName !== hint || suggested.isFetching));
	const available = check.data?.available === true && !pending;
	const error = save.error
		? addressProblem(save.error, ru)
		: !valid(slug)
			? t(
					ru,
					"3–63 ta lotin harfi, raqam yoki chiziqcha kiriting.",
					"Введите 3–63 латинские буквы, цифры или дефис.",
				)
			: check.isError
				? t(
						ru,
						"Tekshirib bo‘lmadi. Qayta urining.",
						"Не удалось проверить. Повторите.",
					)
				: check.data?.available === false && !pending
					? check.data.availability === "invalid"
						? t(ru, "Bu nomdan foydalanib bo‘lmaydi.", "Этот адрес недоступен.")
						: check.data.availability === "taken"
							? t(
									ru,
									"Bu manzil band. Boshqasini yozing.",
									"Этот адрес занят. Введите другой.",
								)
							: t(
									ru,
									"Bu manzil band yoki ruxsat etilmagan.",
									"Адрес занят или недоступен.",
								)
					: undefined;
	return (
		<div className="grid min-w-0 gap-4">
			{state.address_set ? (
				<div className="grid gap-2">
					<div className="flex items-center gap-2 text-link type-small font-semibold">
						<Check size={18} />
						{t(ru, "Manzil saqlandi", "Адрес сохранён")}
					</div>
					<div className="flex min-w-0 items-center gap-2 rounded-sm border border-divider bg-panel-sunken p-3">
						<span className="min-w-0 flex-1 break-all type-small">{url}</span>
						<Button
							variant="secondary"
							aria-label={t(
								ru,
								"Sinash uchun nusxalash",
								"Скопировать для проверки",
							)}
							onClick={() =>
								void navigator.clipboard
									.writeText(url)
									.then(() => setCopied(true))
									.catch(() => setCopied(false))
							}
						>
							<Copy size={16} />
							{copied ? t(ru, "Nusxalandi", "Скопировано") : ""}
						</Button>
					</div>
					<p className="m-0 type-small text-muted">
						{ready
							? t(
									ru,
									"Havola Telegram botingizga olib borishi kerak. Reklamada ishlatishdan oldin uni ochib sinang.",
									"Ссылка должна открывать ваш Telegram-бот. Проверьте её перед публикацией.",
								)
							: t(
									ru,
									"Hozircha mijozlarga ulashmang. Botni ulang va do‘konni oching, keyin havolani sinang.",
									"Пока не делитесь с покупателями. Подключите бота, откройте магазин и проверьте ссылку.",
								)}
						{ready && (
							<a
								href={url}
								target="_blank"
								rel="noreferrer"
								className="block mt-2 text-link font-semibold"
							>
								{t(ru, "Havolani sinash", "Проверить ссылку")}
							</a>
						)}
					</p>
				</div>
			) : (
				<>
					<p className="m-0 type-small text-muted">
						{t(
							ru,
							"Do‘koningiz uchun esda qoladigan manzil tanlang. U xaridorlarni Telegram’ga yo‘naltiradi.",
							"Выберите запоминающийся адрес. Он направит покупателей в Telegram.",
						)}
					</p>
					<FormField
						label={t(ru, "Do‘kon manzili", "Адрес магазина")}
						error={error}
					>
						{(props) => (
							<div className="flex min-w-0 items-center gap-2">
								<input
									{...props}
									name="onboarding-address"
									className={cn(controlClass, "min-w-0 flex-1")}
									value={slug}
									maxLength={63}
									autoComplete="off"
									autoCapitalize="none"
									spellCheck={false}
									onChange={(e) => update(e.target.value)}
								/>
								<span className="max-w-[48%] break-all type-small text-muted">
									.{state.domain}
								</span>
							</div>
						)}
					</FormField>
					<div aria-live="polite" className="min-w-0 grid gap-2 type-small">
						<span className="break-all text-muted">{url}</span>
						{valid(slug) && pending && (
							<span className="text-muted">
								{t(ru, "Tekshirilmoqda…", "Проверяем…")}
							</span>
						)}
						{valid(slug) && available && (
							<span className="flex gap-1 items-center text-link">
								<Check size={16} />
								{t(ru, "Manzil bo‘sh", "Адрес свободен")}
							</span>
						)}
						{check.isError && (
							<Button variant="secondary" onClick={() => void check.refetch()}>
								{t(ru, "Qayta tekshirish", "Проверить снова")}
							</Button>
						)}
						{!pending &&
							check.data?.available === false &&
							!!check.data.alternatives.length && (
								<div className="flex flex-wrap gap-2">
									{check.data.alternatives.map((item) => (
										<Button
											key={item}
											variant="secondary"
											onClick={() => update(item)}
										>
											{item}
										</Button>
									))}
								</div>
							)}
					</div>
					<p className="m-0 type-caption text-muted">
						{t(
							ru,
							"Saqlangan manzilni hozircha o‘zgartirib bo‘lmaydi.",
							"Сохранённый адрес пока нельзя изменить.",
						)}
					</p>
					<Button
						disabled={!valid(slug) || !available || save.isPending}
						aria-busy={save.isPending}
						onClick={() => save.mutate()}
					>
						{save.isPending
							? t(ru, "Saqlanmoqda…", "Сохраняем…")
							: t(ru, "Manzilni saqlash", "Сохранить адрес")}
					</Button>
				</>
			)}
		</div>
	);
}

/** The address of a launched store on the settings page. */
export function AddressSettings({ store, ru }: { store: Store; ru: boolean }) {
	const result = useOnboarding(store);
	if (!result.data?.enabled) return null;
	return (
		<section className="grid gap-4 rounded-md border border-divider bg-panel p-4">
			<h2 className="m-0 type-heading">
				{t(ru, "Domen va Telegram", "Адрес и Telegram")}
			</h2>
			<Address store={store} ru={ru} state={result.data} />
			<Link to="/bot" className="font-semibold text-link">
				{t(ru, "Telegram bot sozlamalari", "Настройки Telegram-бота")}
			</Link>
		</section>
	);
}
