import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, ExternalLink, Plus, Upload } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button, buttonVariants } from "./button";
import { cn } from "./cn";
import { controlClass, FormField, imageTypes, Select } from "./components";
import { canRetry, ImageQueue } from "./image-queue";
import { useLoading } from "./loader";
import { Card } from "./product-form";
import { imageError } from "./product-images";
import { ApiError, request, type Store, type useSwitchStore } from "./session";
import {
	canEditStore,
	changed,
	initials,
	linkPattern,
	SaveBar,
	type Storefront,
	useStorefront,
} from "./settings";
import { createError, Failure, useCreateStore } from "./stores";
import { localized } from "./workspace";

type Values = { name: string; slug: string; time_zone: string };
type Details = Values & { store_id: string };
// The server has the same rules.
const slugPattern = /^(?!.*--)[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;
const maxName = 120;
const maxDescription = 160;

/** The active store on the left and the stores of the seller on the right. */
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
	return (
		<div
			className={cn(
				"grid items-start gap-4 lg:gap-6",
				editable && "xl:grid-cols-[minmax(0,1fr)_23.75rem]",
			)}
		>
			{editable && <StoreForm store={store} ru={ru} onDirty={setDirty} />}
			<div className="min-w-0 max-xl:order-first">
				<StoreList
					stores={stores}
					change={change}
					locked={dirty}
					create={editable}
					ru={ru}
				/>
			</div>
		</div>
	);
}

function Logo({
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

function StoreList({
	stores,
	change,
	locked,
	create,
	ru,
}: {
	stores: Store[];
	change: ReturnType<typeof useSwitchStore>;
	/** The form has unsaved changes. A switch would lose them. */
	locked: boolean;
	create: boolean;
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
							<Logo name={item.name} className="size-11 rounded-sm bg-panel" />
							<span className="grid min-w-0 flex-1">
								<span className="truncate font-semibold">{item.name}</span>
								<span className="truncate type-small text-muted">
									{[item.slug, item.role && localized(item.role, ru)]
										.filter(Boolean)
										.join(" · ")}
								</span>
							</span>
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
			{create && <AddStore ru={ru} disabled={locked || change.isPending} />}
			{locked && (
				<p className="m-0 type-small text-muted">
					{ru
						? "Чтобы сменить или добавить магазин, сохраните или отмените изменения."
						: "Do‘konni almashtirish yoki qo‘shish uchun avval o‘zgarishlarni saqlang yoki bekor qiling."}
				</p>
			)}
		</Card>
	);
}

function AddStore({ ru, disabled }: { ru: boolean; disabled: boolean }) {
	const [open, setOpen] = useState(false);
	const [name, setName] = useState("");
	const create = useCreateStore();
	if (!open)
		return (
			<Button
				variant="secondary"
				size="block"
				disabled={disabled}
				onClick={() => setOpen(true)}
			>
				<Plus aria-hidden="true" size={18} />
				{ru ? "Добавить магазин" : "Do‘kon qo‘shish"}
			</Button>
		);
	return (
		<form
			className="grid gap-3 border-t border-divider pt-4"
			onSubmit={(e) => {
				e.preventDefault();
				create.mutate(name);
			}}
		>
			<FormField
				label={ru ? "Название нового магазина" : "Yangi do‘kon nomi"}
				required
				error={create.error ? createError(create.error, ru) : undefined}
			>
				{(props) => (
					<input
						{...props}
						// biome-ignore lint/a11y/noAutofocus: the employee has just opened this form.
						autoFocus
						className={controlClass}
						maxLength={maxName}
						pattern=".*\S.*"
						required
						value={name}
						onChange={(e) => setName(e.target.value)}
					/>
				)}
			</FormField>
			<div className="flex flex-wrap gap-2">
				<Button
					type="submit"
					disabled={disabled || create.isPending || create.isSuccess}
				>
					{ru ? "Создать" : "Yaratish"}
				</Button>
				<Button
					variant="ghost"
					disabled={create.isPending}
					onClick={() => {
						setOpen(false);
						setName("");
						create.reset();
					}}
				>
					{ru ? "Отменить" : "Bekor qilish"}
				</Button>
			</div>
		</form>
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
	useLoading(details.isPending);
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
	if (!details.data || !front.query.data) return <div />;
	return (
		<Fields
			saved={details.data}
			front={front}
			upload={store.permissions?.includes("media.write") ?? true}
			ru={ru}
			onDirty={onDirty}
		/>
	);
}

function Fields({
	saved,
	front,
	upload,
	ru,
	onDirty,
}: {
	saved: Details;
	front: ReturnType<typeof useStorefront>;
	/** The employee can upload images. */
	upload: boolean;
	ru: boolean;
	onDirty: (dirty: boolean) => void;
}) {
	const client = useQueryClient();
	const [draft, setDraft] = useState<Partial<Values>>({});
	const [edits, setEdits] = useState<Partial<Storefront>>({});
	const [queue] = useState(() => new ImageQueue(saved.store_id));
	const [picture] = useSyncExternalStore(queue.subscribe, queue.snapshot);
	const file = useRef<HTMLInputElement>(null);
	useEffect(() => () => queue.clear(), [queue]);
	const uploading =
		picture?.state === "queued" || picture?.state === "uploading";
	const links: Partial<Storefront> = {
		...edits,
		...(edits.description !== undefined && {
			description: edits.description.trim(),
		}),
		...(picture?.media && { logo: "", logo_media: picture.media }),
	};
	const [copied, setCopied] = useState(false);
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
				client.setQueriesData<{ stores: Store[] }>(
					{ queryKey: ["my-stores"] },
					(data) =>
						data && {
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
					? "Этот адрес занят"
					: "Bu havola nomi band"
				: undefined;
	const linkOk = linkPattern.test(look.product_link);
	const linkError =
		look.product_link && !linkOk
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
		setCopied(false);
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
								<div className="flex flex-wrap gap-2">
									<input
										ref={file}
										type="file"
										hidden
										accept={imageTypes.join(",")}
										aria-label={ru ? "Файл логотипа" : "Logotip fayli"}
										onChange={(e) => {
											const chosen = [...(e.target.files ?? [])].slice(0, 1);
											e.target.value = "";
											if (!chosen.length) return;
											queue.clear();
											queue.add(chosen);
											save.reset();
										}}
									/>
									<Button
										variant="secondary"
										onClick={() => file.current?.click()}
									>
										<Upload aria-hidden="true" size={16} />
										{ru ? "Загрузить фото" : "Rasm yuklash"}
									</Button>
									{picture && canRetry(picture) && (
										<Button
											variant="ghost"
											onClick={() => queue.retry(picture.key)}
										>
											{ru ? "Повторить" : "Qayta urinish"}
										</Button>
									)}
									{(logo || picture) && (
										<Button
											variant="ghost"
											onClick={() => {
												queue.clear();
												setLook({ logo: "", logo_media: "" });
											}}
										>
											{ru ? "Удалить" : "O‘chirish"}
										</Button>
									)}
								</div>
							)}
							{picture?.state === "error" ? (
								<p role="alert" className="m-0 type-small text-danger">
									{imageError(picture, ru)}
								</p>
							) : (
								<p className="m-0 type-small text-muted">
									{uploading
										? ru
											? `Загрузка, ${picture.percent}%`
											: `Yuklanmoqda, ${picture.percent}%`
										: ru
											? "Квадратный PNG, JPG или WebP. Без логотипа видны первые буквы названия."
											: "Kvadrat PNG, JPG yoki WebP. Logotip bo‘lmasa, nomning bosh harflari chiqadi."}
								</p>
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
						<FormField
							label={ru ? "Адрес в ссылке" : "Havola nomi"}
							required
							error={slugError}
							hint={
								"slug" in changes
									? ru
										? "После сохранения старые ссылки на магазин перестанут работать"
										: "Saqlangach, do‘konning eski havolalari ishlamay qoladi"
									: ru
										? "Латинские буквы, цифры и дефис"
										: "Lotin harflari, raqam va chiziqcha"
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
									onChange={(e) => set({ slug: e.target.value.toLowerCase() })}
								/>
							)}
						</FormField>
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
							<FormField
								label={ru ? "Ссылка на мини-приложение" : "Mini ilova havolasi"}
								error={linkError}
								hint={
									linkError
										? undefined
										: linkOk
											? ru
												? "Ссылка записана верно"
												: "Havola to‘g‘ri yozilgan"
											: ru
												? "Возьмите ссылку у своего бота в Telegram"
												: "Havolani Telegramdagi botingizdan oling"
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
						</div>
						<div className="flex flex-wrap gap-2 sm:pt-6.5">
							<Button
								variant="secondary"
								className="min-h-(--size-tap)"
								disabled={!linkOk}
								onClick={() =>
									void navigator.clipboard.writeText(look.product_link).then(
										() => setCopied(true),
										() => setCopied(false),
									)
								}
							>
								{copied ? (
									<Check aria-hidden="true" size={16} />
								) : (
									<Copy aria-hidden="true" size={16} />
								)}
								{copied
									? ru
										? "Скопировано"
										: "Nusxalandi"
									: ru
										? "Копировать"
										: "Nusxalash"}
							</Button>
							{linkOk && (
								<a
									className={cn(
										buttonVariants({ variant: "secondary" }),
										"min-h-(--size-tap) no-underline",
									)}
									href={look.product_link}
									target="_blank"
									rel="noreferrer"
								>
									<ExternalLink aria-hidden="true" size={16} />
									{ru ? "Открыть" : "Ochib ko‘rish"}
								</a>
							)}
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
