import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "./button";
import { cn } from "./cn";
import { controlClass, FormField, Select } from "./components";
import { initials } from "./format";
import { ImagePicker, useOneImage } from "./image-picker";
import { useLoading } from "./loader";
import { AddressSettings, useOnboarding } from "./onboarding";
import { Card } from "./product-form";
import {
	ApiError,
	request,
	type Store,
	type MyStores,
	type useSwitchStore,
} from "./session";
import {
	canEditStore,
	changed,
	LinkActions,
	linkPattern,
	SaveBar,
	type Storefront,
	useStorefront,
} from "./settings";
import { type Bot, botLink, useStoreBot } from "./store-bot";
import { Failure } from "./stores";
import { localized } from "./workspace";

type Values = { name: string; slug: string; time_zone: string };
type Details = Values & { store_id: string };
// The server has the same rules.
const slugPattern = /^(?!.*--)[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;
const maxName = 120;
const maxDescription = 160;

/** The active store on the left. An account with more stores gets the list on the right. */
export function StorePage({
	store,
	stores,
	change,
	ru,
}: {
	store?: Store;
	stores: Store[];
	change: ReturnType<typeof useSwitchStore>;
	ru: boolean;
}) {
	const [dirty, setDirty] = useState(false);
	const editable = !!store && canEditStore(store.permissions);
	const listed = !editable || stores.length > 1;
	return (
		<div
			className={cn(
				"grid items-start gap-4 lg:gap-6",
				editable && listed && "xl:grid-cols-[minmax(0,1fr)_23.75rem]",
			)}
		>
			{editable && (
				<div className="grid gap-4 min-w-0">
					<StoreForm store={store} ru={ru} onDirty={setDirty} />
					<AddressSettings store={store} ru={ru} />
				</div>
			)}
			{listed && (
				<div className="min-w-0 max-xl:order-first">
					{store && stores.length === 1 ? (
						<Card title={ru ? "Магазин" : "Do‘kon"}>
							<div className="flex min-h-18 items-center gap-3">
								<StoreRow store={store} ru={ru} />
							</div>
						</Card>
					) : (
						<StoreList stores={stores} change={change} locked={dirty} ru={ru} />
					)}
				</div>
			)}
		</div>
	);
}

/** The logo of the store, or the first letters of its name. */
export function Logo({
	name,
	url,
	className,
}: {
	name: string;
	url?: string;
	className: string;
}) {
	return (
		<span
			aria-hidden="true"
			className={cn(
				"grid shrink-0 place-items-center overflow-hidden bg-accent-soft font-semibold text-link",
				className,
			)}
		>
			{url ? (
				<img
					src={url}
					alt=""
					referrerPolicy="no-referrer"
					className="size-full object-cover"
				/>
			) : (
				initials(name)
			)}
		</span>
	);
}

function StoreRow({ store, ru }: { store: Store; ru: boolean }) {
	return (
		<>
			<Logo name={store.name} className="size-11 rounded-sm bg-panel" />
			<span className="grid min-w-0 flex-1">
				<span className="truncate font-semibold">{store.name}</span>
				<span className="truncate type-small text-muted">
					{[store.slug, store.role && localized(store.role, ru)]
						.filter(Boolean)
						.join(" · ")}
				</span>
			</span>
		</>
	);
}

/** Only for an account that already has more stores. It cannot add one. */
function StoreList({
	stores,
	change,
	locked,
	ru,
}: {
	stores: Store[];
	change: ReturnType<typeof useSwitchStore>;
	/** The form has unsaved changes. A switch would lose them. */
	locked: boolean;
	ru: boolean;
}) {
	const [query, setQuery] = useState("");
	const search = ru ? "Поиск магазина" : "Do‘kon qidirish";
	const visible = stores.filter(({ name }) =>
		name.toLowerCase().includes(query.trim().toLowerCase()),
	);
	return (
		<Card
			title={ru ? "Мои магазины" : "Do‘konlarim"}
			aside={
				<span className="type-small text-muted">
					{stores.length} {ru ? "шт." : "ta"}
				</span>
			}
		>
			{stores.length > 5 && (
				<input
					type="search"
					aria-label={search}
					placeholder={search}
					className={cn(controlClass, "mt-0")}
					value={query}
					onChange={(e) => setQuery(e.target.value)}
				/>
			)}
			<ul className="m-0 grid list-none gap-2 p-0">
				{visible.map((item) => (
					<li key={item.store_id}>
						<button
							type="button"
							aria-pressed={item.active}
							disabled={!item.active && (locked || change.isPending)}
							onClick={() => {
								if (!item.active) change.mutate(item);
							}}
							className="flex min-h-18 w-full items-center gap-3 rounded-sm border border-divider bg-panel p-3 text-start text-ink enabled:hover:bg-panel-sunken disabled:opacity-60 aria-pressed:border-accent aria-pressed:bg-accent-soft"
						>
							<StoreRow store={item} ru={ru} />
							{item.active && (
								<span className="grid size-6 shrink-0 place-items-center rounded-full bg-accent text-on-accent">
									<Check aria-hidden="true" size={14} strokeWidth={3} />
								</span>
							)}
						</button>
					</li>
				))}
			</ul>
			{!visible.length && (
				<p className="m-0 type-small text-muted">
					{ru ? "Магазин не найден" : "Bunday do‘kon topilmadi"}
				</p>
			)}
			{locked && (
				<p className="m-0 type-small text-muted">
					{ru
						? "Чтобы сменить магазин, сохраните или отмените изменения."
						: "Do‘konni almashtirish uchun avval o‘zgarishlarni saqlang yoki bekor qiling."}
				</p>
			)}
		</Card>
	);
}

/** Name, logo, address, time zone and Telegram link. Mount it with the store ID as the key. */
function StoreForm({
	store,
	ru,
	onDirty,
}: {
	store: Store;
	ru: boolean;
	onDirty: (dirty: boolean) => void;
}) {
	const details = useQuery({
		queryKey: ["store", store.store_id],
		queryFn: async ({ signal }) => {
			const data = await request<Details>("store", { signal });
			// Another tab can switch the store of the session.
			if (data.store_id !== store.store_id) throw new ApiError(409);
			return data;
		},
	});
	const front = useStorefront(store);
	const onboarding = useOnboarding(store);
	const bot = useStoreBot(store);
	useLoading(details.isPending || bot.isPending);
	const error = details.error ?? front.query.error;
	if (error)
		return (
			<Failure
				error={error}
				lang={ru ? "ru" : "uz-Latn"}
				retry={() => {
					void details.refetch();
					void front.query.refetch();
				}}
			/>
		);
	// Without an answer about the bot, the form keeps the manual link.
	if (!details.data || !front.query.data || bot.isPending) return <div />;
	return (
		<Fields
			saved={details.data}
			addressLocked={onboarding.data?.address_set === true}
			brandedAddress={onboarding.data?.enabled === true}
			front={front}
			bot={bot.data?.bot}
			upload={store.permissions?.includes("media.write") ?? true}
			ru={ru}
			onDirty={onDirty}
		/>
	);
}

function Fields({
	saved,
	addressLocked,
	brandedAddress,
	front,
	bot,
	upload,
	ru,
	onDirty,
}: {
	saved: Details;
	addressLocked: boolean;
	brandedAddress: boolean;
	front: ReturnType<typeof useStorefront>;
	bot?: Bot | null;
	/** The employee can upload images. */
	upload: boolean;
	ru: boolean;
	onDirty: (dirty: boolean) => void;
}) {
	const client = useQueryClient();
	const [draft, setDraft] = useState<Partial<Values>>({});
	const [edits, setEdits] = useState<Partial<Storefront>>({});
	const image = useOneImage(saved.store_id);
	const { queue, picture, uploading } = image;
	const links: Partial<Storefront> = {
		...edits,
		...(edits.description !== undefined && {
			description: edits.description.trim(),
		}),
		...(picture?.media && { logo: "", logo_media: picture.media }),
	};
	const shown = { ...saved, ...draft };
	const look = { ...front.values, ...edits };
	const removed = edits.logo_media === "";
	const logo = picture?.preview ?? (removed ? "" : front.logo);
	const changes = changed<Values>(
		saved,
		Object.fromEntries(
			Object.entries(draft).map(([key, value]) => [key, value.trim()]),
		),
	);
	const linkChanges = changed(front.values, links);
	const editedStore = Object.keys(changes).length > 0;
	const editedLinks = Object.keys(linkChanges).length > 0;
	const dirty = editedStore || editedLinks || uploading;
	useEffect(() => onDirty(dirty), [dirty, onDirty]);
	const save = useMutation({
		mutationFn: async () => {
			if (editedStore) {
				const result = await request<Details>("store", {
					method: "PATCH",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						...changes,
						expected_store_id: saved.store_id,
					}),
				});
				client.setQueryData(["store", saved.store_id], result);
				setDraft({});
				// The header and the list show the new name at once.
				client.setQueriesData<MyStores>(
					{ queryKey: ["my-stores"] },
					(data) =>
						data && {
							...data,
							stores: data.stores.map((s) =>
								s.store_id === result.store_id
									? { ...s, name: result.name, slug: result.slug }
									: s,
							),
						},
				);
			}
			if (editedLinks) {
				await front.save(linkChanges);
				setEdits({});
				queue.clear();
			}
		},
	});
	const nameError =
		"name" in changes && !changes.name
			? ru
				? "Введите название"
				: "Nomini kiriting"
			: undefined;
	const taken =
		save.error instanceof ApiError && save.error.code === "SLUG_TAKEN";
	const slugError =
		changes.slug !== undefined && !slugPattern.test(changes.slug)
			? ru
				? "От 3 до 63 знаков: латинские строчные буквы, цифры и одиночные дефисы между ними"
				: "3–63 belgi: kichik lotin harflari, raqamlar va ular orasida bittadan chiziqcha"
			: taken
				? ru
					? "Этот адрес занят. Введите другой."
					: "Bu manzil band. Boshqasini yozing."
				: undefined;
	/** The bot opens the saved address, not the typed one. */
	const ready = botLink(bot, saved.slug);
	const linkOk = linkPattern.test(look.product_link);
	const linkError =
		!ready && look.product_link && !linkOk
			? ru
				? "Ссылка должна иметь вид https://t.me/bot?startapp=…"
				: "Havola https://t.me/bot?startapp=… ko‘rinishida bo‘lishi kerak"
			: undefined;
	const valid = !nameError && !slugError && !linkError;
	function set(change: Partial<Values>) {
		setDraft({ ...draft, ...change });
		save.reset();
	}
	function setLook(change: Partial<Storefront>) {
		setEdits({ ...edits, ...change });
		save.reset();
	}
	const zones = Intl.supportedValuesOf("timeZone");
	if (!zones.includes(saved.time_zone)) zones.unshift(saved.time_zone);
	const clock = new Intl.DateTimeFormat("ru", {
		hour: "2-digit",
		minute: "2-digit",
		timeZone: shown.time_zone,
	}).format(new Date());
	return (
		<form
			noValidate
			className="min-w-0"
			onSubmit={(e) => {
				e.preventDefault();
				if (dirty && valid && !uploading) save.mutate();
			}}
		>
			<fieldset
				disabled={save.isPending}
				className="m-0 grid min-w-0 gap-4 border-0 p-0"
			>
				<Card title={ru ? "Данные магазина" : "Do‘kon ma’lumotlari"}>
					<div className="flex flex-wrap items-center gap-4">
						<Logo
							name={shown.name}
							url={logo}
							className="size-22 rounded-md type-title"
						/>
						<div className="grid min-w-0 flex-[1_1_16rem] gap-2">
							{upload && (
								<ImagePicker
									image={image}
									shown={!!logo}
									label={ru ? "Файл логотипа" : "Logotip fayli"}
									hint={
										ru
											? "Квадратный PNG, JPG или WebP. Без логотипа видны первые буквы названия."
											: "Kvadrat PNG, JPG yoki WebP. Logotip bo‘lmasa, nomning bosh harflari chiqadi."
									}
									ru={ru}
									onSelect={save.reset}
									onRemove={() => setLook({ logo: "", logo_media: "" })}
								/>
							)}
						</div>
					</div>
					<FormField
						label={ru ? "Название магазина" : "Do‘kon nomi"}
						required
						error={nameError}
					>
						{(props) => (
							<input
								{...props}
								className={controlClass}
								name="name"
								maxLength={maxName}
								required
								value={shown.name}
								onChange={(e) => set({ name: e.target.value })}
							/>
						)}
					</FormField>
					<FormField
						label={ru ? "Краткое описание" : "Qisqa tavsif"}
						hint={
							ru
								? "Покупатель видит его под названием магазина"
								: "Xaridor uni do‘kon nomi ostida ko‘radi"
						}
					>
						{(props) => (
							<input
								{...props}
								className={controlClass}
								name="description"
								maxLength={maxDescription}
								value={look.description}
								onChange={(e) => setLook({ description: e.target.value })}
							/>
						)}
					</FormField>
					<div className="grid min-w-0 items-start gap-4 md:grid-cols-2">
						{!brandedAddress && (
							<FormField
								label={ru ? "Адрес магазина" : "Do‘kon manzili"}
								required
								error={slugError}
								hint={
									"slug" in changes
										? ru
											? "После сохранения старые ссылки на магазин перестанут работать"
											: "Saqlangach, do‘konning eski havolalari ishlamay qoladi"
										: ru
											? "Эта часть стоит в ссылке на магазин. Латинские буквы, цифры и дефис"
											: "Do‘kon havolasida shu nom turadi. Lotin harflari, raqam va chiziqcha"
								}
							>
								{(props) => (
									<input
										{...props}
										className={controlClass}
										name="slug"
										maxLength={63}
										autoCapitalize="none"
										autoComplete="off"
										spellCheck={false}
										required
										value={shown.slug}
										disabled={addressLocked}
										onChange={(e) =>
											set({ slug: e.target.value.toLowerCase() })
										}
									/>
								)}
							</FormField>
						)}
						<FormField
							label={ru ? "Часовой пояс" : "Vaqt zonasi"}
							hint={
								ru
									? `Сейчас в магазине ${clock}`
									: `Do‘konda hozir soat ${clock}`
							}
						>
							{(props) => (
								<span className="mt-1.5 block">
									<Select
										{...props}
										name="time_zone"
										value={shown.time_zone}
										onChange={(e) => set({ time_zone: e.target.value })}
									>
										{zones.map((zone) => (
											<option key={zone}>{zone}</option>
										))}
									</Select>
								</span>
							)}
						</FormField>
					</div>
				</Card>
				<Card
					title={ru ? "Ссылка Telegram" : "Telegram havolasi"}
					hint={
						ru
							? "По этой ссылке покупатель открывает магазин в Telegram."
							: "Xaridor shu havola orqali do‘koningizni Telegramda ochadi."
					}
				>
					<div className="flex flex-wrap items-start gap-2">
						<div className="min-w-0 flex-[1_1_15rem]">
							{ready ? (
								<FormField
									label={ru ? "Ссылка на магазин" : "Do‘kon havolasi"}
									hint={
										ru
											? "Ссылка создана автоматически для бота магазина"
											: "Havola do‘kon boti uchun avtomatik tayyorlangan"
									}
								>
									{(props) => (
										<input
											{...props}
											className={controlClass}
											type="url"
											readOnly
											value={ready}
										/>
									)}
								</FormField>
							) : (
								<FormField
									label={
										ru
											? "Ссылка на магазин в Telegram"
											: "Telegramdagi do‘kon havolasi"
									}
									error={linkError}
									hint={
										linkError
											? undefined
											: linkOk
												? ru
													? "Ссылка записана верно"
													: "Havola to‘g‘ri yozilgan"
												: ru
													? "Скопируйте ссылку, которая открывает магазин в вашем боте"
													: "Botingizda do‘konni ochadigan havolani nusxalab qo‘ying"
									}
								>
									{(props) => (
										<input
											{...props}
											className={controlClass}
											type="url"
											placeholder="https://t.me/bot?startapp=…"
											value={look.product_link}
											onChange={(e) =>
												setLook({ product_link: e.target.value.trim() })
											}
										/>
									)}
								</FormField>
							)}
						</div>
						<div className="flex flex-wrap gap-2 sm:pt-6.5">
							<LinkActions
								href={ready || look.product_link}
								disabled={!ready && !linkOk}
								ru={ru}
							/>
						</div>
					</div>
				</Card>
				<SaveBar
					ru={ru}
					dirty={dirty}
					valid={valid}
					wait={
						uploading
							? ru
								? "Фото загружается"
								: "Rasm yuklanmoqda"
							: undefined
					}
					saved={save.isSuccess}
					error={taken ? undefined : save.error}
					onReset={() => {
						setDraft({});
						setEdits({});
						queue.clear();
						save.reset();
					}}
				/>
			</fieldset>
		</form>
	);
}
