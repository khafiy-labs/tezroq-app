import { Dialog } from "@base-ui/react/dialog";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { FolderTree, Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import { type ComponentProps, type ReactNode, useRef, useState } from "react";
import { PageTabs, productPages } from "./admin";
import { Button } from "./button";
import { cn } from "./cn";
import {
	ConfirmDialog,
	controlClass,
	FormField,
	Select,
	SheetGrip,
	sheetClass,
} from "./components";
import { ImagePicker, useOneImage } from "./image-picker";
import { useLoading } from "./loader";
import { limitText } from "./plan-limit";
import { changePart, versionConflict } from "./product-save";
import {
	ApiError,
	request,
	requestAll,
	type Store,
	useOnline,
} from "./session";
import { EmptyState, ErrorState } from "./states";

export type Category = {
	id: string;
	name: string;
	display_name?: string;
	parent_id: string | null;
	version?: string;
	media_id?: string | null;
	/** Preview address of the image, or an empty text. */
	image_url?: string;
};

const categoriesKey = (store: Store) => ["categories", store.store_id];
const categoriesPath = (store: Store) =>
	`stores/${encodeURIComponent(store.store_id)}/categories`;
export function useCategories(
	store: Store,
	enabled = true,
	locale?: "ru" | "uz-Latn",
) {
	return useQuery({
		queryKey: [...categoriesKey(store), locale ?? ""],
		enabled,
		queryFn: ({ signal }) =>
			requestAll<Category>(
				categoriesPath(store) + (locale ? "?locale=" + locale : ""),
				signal,
			),
	});
}

/** "Erkaklar › Ko‘ylaklar" for each category, in alphabetical order. */
export function categoryPaths(items: Category[]) {
	const byId = new Map(items.map((item) => [item.id, item]));
	return items
		.map(({ id }) => {
			const names: string[] = [];
			let at = byId.get(id);
			// The database rejects cycles. The bound protects the page from bad data.
			while (at && names.length < 20) {
				names.unshift(at.display_name ?? at.name);
				at = byId.get(at.parent_id ?? "");
			}
			return { id, label: names.join(" › ") };
		})
		.sort((a, b) => a.label.localeCompare(b.label));
}

type Node = { category: Category; depth: number };
/** Each category, then the categories inside it. */
function tree(items: Category[], parent = "", depth = 0): Node[] {
	return items
		.filter(({ parent_id }) => (parent_id ?? "") === parent)
		.sort((a, b) =>
			(a.display_name ?? a.name).localeCompare(b.display_name ?? b.name),
		)
		.flatMap((category) => [
			{ category, depth },
			...tree(items, category.id, depth + 1),
		]);
}

const uz = {
	add: "Yangi kategoriya",
	create: "Kategoriya yaratish",
	first: "Birinchi kategoriyani yarating",
	firstText:
		"Do‘koningizda hali kategoriya yo‘q. Shu yerda yaratsangiz, formaga o‘zi qo‘yiladi.",
	edit: "Kategoriyani tahrirlash",
	name: "Kategoriya nomi",
	parent: "Qaysi kategoriya ichida",
	root: "Asosiy daraja",
	file: "Kategoriya rasmi fayli",
	hint: "Ixtiyoriy. Kvadrat PNG, JPG yoki WebP",
	uploading: "Rasm yuklanmoqda",
	save: "Saqlash",
	saving: "Saqlanmoqda…",
	cancel: "Yopish",
	required: "Majburiy maydon",
	exists: "Bu yerda shunday nomli kategoriya bor. Boshqa nom yozing",
	offline:
		"Javob kelmadi. Yozganlaringiz shu oynada turibdi. Internetni tekshirib, qayta urining",
	gone: "Kategoriya topilmadi. Uni boshqa xodim o‘chirgan bo‘lishi mumkin. Sahifani yangilang",
	forbidden:
		"Kategoriyalarni o‘zgartirishga ruxsatingiz yo‘q. Do‘kon egasidan so‘rang",
	changed: "Kategoriya shu orada o‘zgardi. Tekshirib, qayta urining",
	invalid: "Ma’lumot saqlanmadi. Maydonlarni tekshirib, tuzating",
	failed: "Bajarilmadi. Qayta urining",
	empty: "Hali kategoriya yo‘q",
	emptyText:
		"Mahsulotlarni guruhlash uchun kategoriya yarating, masalan, Ko‘ylaklar.",
	loadFailed: "Ma’lumot yuklanmadi",
	denied: "Ruxsat yo‘q",
	retry: "Qayta urinish",
	addInside: (name: string) => `${name}: ichiga qo‘shish`,
	editOne: (name: string) => `${name}: tahrirlash`,
	removeOne: (name: string) => `${name}: o‘chirish`,
	removeTitle: (name: string) => `«${name}» kategoriyasini o‘chirasizmi?`,
	removeText: "Uni tiklab bo‘lmaydi.",
	hasChildren:
		"Ichida boshqa kategoriyalar bor. Avval ularni ko‘chiring yoki o‘chiring.",
	used: "Bu kategoriyada mahsulot bor, arxivdagilar ham hisoblanadi. Uni o‘chirib bo‘lmaydi",
	remove: "O‘chirish",
	removing: "O‘chirilmoqda…",
	back: "Qaytish",
};
const ru: typeof uz = {
	add: "Новая категория",
	create: "Создать категорию",
	first: "Создайте первую категорию",
	firstText:
		"В магазине пока нет категорий. Созданная здесь категория сразу подставится в форму.",
	edit: "Изменить категорию",
	name: "Название категории",
	parent: "Внутри какой категории",
	root: "Верхний уровень",
	file: "Файл фото категории",
	hint: "Необязательно. Квадратный PNG, JPG или WebP",
	uploading: "Фото загружается",
	save: "Сохранить",
	saving: "Сохранение…",
	cancel: "Закрыть",
	required: "Обязательное поле",
	exists: "Здесь уже есть категория с таким названием. Введите другое",
	offline:
		"Нет ответа. Введённое осталось в этом окне. Проверьте интернет и повторите",
	gone: "Категория не найдена. Возможно, её удалил другой сотрудник. Обновите страницу",
	forbidden:
		"У вас нет права изменять категории. Обратитесь к владельцу магазина",
	changed: "Категория за это время изменилась. Проверьте и повторите",
	invalid: "Данные не сохранены. Проверьте и исправьте поля",
	failed: "Не удалось выполнить. Повторите",
	empty: "Категорий пока нет",
	emptyText:
		"Создайте категорию, чтобы сгруппировать товары, например Рубашки.",
	loadFailed: "Данные не загрузились",
	denied: "Нет доступа",
	retry: "Повторить",
	addInside: (name) => `${name}: добавить внутрь`,
	editOne: (name) => `${name}: изменить`,
	removeOne: (name) => `${name}: удалить`,
	removeTitle: (name) => `Удалить категорию «${name}»?`,
	removeText: "Восстановить её нельзя.",
	hasChildren:
		"Внутри есть другие категории. Сначала перенесите или удалите их.",
	used: "В категории есть товары, включая архивные. Её нельзя удалить",
	remove: "Удалить",
	removing: "Удаление…",
	back: "Назад",
};

function explain(error: unknown, t: typeof uz) {
	if (!(error instanceof ApiError)) return t.failed;
	if (error.status === 0) return t.offline;
	if (error.plan) return limitText(error.plan, t === ru);
	if (error.code === versionConflict) return t.changed;
	if (error.status === 403) return t.forbidden;
	if (error.status === 404) return t.gone;
	if (error.status === 422) return t.invalid;
	return t.failed;
}

function Picture({ url, className }: { url?: string; className: string }) {
	return (
		<span
			aria-hidden="true"
			className={cn(
				"grid shrink-0 place-items-center overflow-hidden rounded-sm bg-accent-soft text-link",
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
				<FolderTree size={20} strokeWidth={1.8} />
			)}
		</span>
	);
}

/** Creates a category, or changes `category`. Mount it to open it. */
export function CategoryDialog({
	store,
	ru: russian,
	categories,
	category,
	parent = "",
	onSaved,
	onClose,
	finalFocus,
}: {
	store: Store;
	ru: boolean;
	categories: Category[];
	category?: Category;
	/** The category that gets the new one. */
	parent?: string;
	onSaved?: (id: string) => void;
	onClose: () => void;
	finalFocus?: ComponentProps<typeof Dialog.Popup>["finalFocus"];
}) {
	const t = russian ? ru : uz;
	const client = useQueryClient();
	const image = useOneImage(store.store_id);
	const [name, setName] = useState(category?.name ?? "");
	const [inside, setInside] = useState(category?.parent_id ?? parent);
	const [removed, setRemoved] = useState(false);
	const [nameError, setNameError] = useState("");
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	const working = useRef(false);
	/** The answer to an earlier attempt was lost, so the category can exist. */
	const unsure = useRef(false);
	const { picture, uploading } = image;
	const preview =
		picture?.preview ?? (removed ? "" : (category?.image_url ?? ""));
	const upload = store.permissions?.includes("media.write") ?? true;
	const own = new Set(
		category
			? [
					category.id,
					...tree(categories, category.id).map((n) => n.category.id),
				]
			: [],
	);
	// A category cannot move into itself.
	const parents = categoryPaths(categories).filter(({ id }) => !own.has(id));
	const first = !category && !categories.length;

	function twin(items: Category[], wanted: string) {
		return items.find(
			(item) =>
				item.id !== category?.id &&
				(item.parent_id ?? "") === inside &&
				item.name.trim().toLocaleLowerCase() === wanted.toLocaleLowerCase(),
		);
	}
	async function send(wanted: string) {
		const media = picture?.media ?? (removed ? "" : undefined);
		if (category) {
			const change = {
				...(wanted !== category.name && { name: wanted }),
				...(inside !== (category.parent_id ?? "") && { parent_id: inside }),
				...(media !== undefined &&
					media !== (category.media_id ?? "") && { media_id: media }),
			};
			if (Object.keys(change).length)
				await changePart(
					"PATCH",
					store.store_id,
					`categories/${category.id}`,
					category.version ?? "",
					JSON.stringify(change),
				);
			return category.id;
		}
		const found = unsure.current
			? twin(await requestAll<Category>(categoriesPath(store)), wanted)
			: undefined;
		if (found) return found.id;
		try {
			const { id } = await request<{ id: string }>(categoriesPath(store), {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					name: wanted,
					...(inside && { parent_id: inside }),
					...(media && { media_id: media }),
				}),
			});
			return id;
		} catch (e) {
			if (!(e instanceof ApiError) || e.status === 0 || e.status >= 500)
				unsure.current = true;
			throw e;
		}
	}
	async function save() {
		if (working.current || uploading) return;
		const wanted = name.trim();
		if (!wanted) return setNameError(t.required);
		if (!unsure.current && twin(categories, wanted))
			return setNameError(t.exists);
		working.current = true;
		setBusy(true);
		setError("");
		try {
			const id = await send(wanted);
			await client.refetchQueries({ queryKey: categoriesKey(store) });
			onSaved?.(id);
			onClose();
		} catch (e) {
			setError(explain(e, t));
			if (e instanceof ApiError && [404, 409].includes(e.status))
				void client.invalidateQueries({ queryKey: categoriesKey(store) });
		} finally {
			working.current = false;
			setBusy(false);
		}
	}
	const tap = "min-h-(--size-tap)";
	return (
		<Dialog.Root
			open
			onOpenChange={(open) => {
				if (!open && !working.current) onClose();
			}}
		>
			<Dialog.Portal>
				<Dialog.Backdrop className="fixed inset-0 z-40 bg-scrim" />
				<Dialog.Popup className={sheetClass} finalFocus={finalFocus}>
					<form
						noValidate
						onSubmit={(e) => {
							e.preventDefault();
							// React sends the event of a portal to the product form too.
							e.stopPropagation();
							void save();
						}}
					>
						<fieldset
							disabled={busy}
							className="m-0 grid min-w-0 gap-3 border-0 p-0"
						>
							<SheetGrip />
							<Dialog.Title className="m-0 type-heading text-ink">
								{category ? t.edit : first && onSaved ? t.first : t.add}
							</Dialog.Title>
							{first && onSaved && (
								<Dialog.Description className="m-0 text-muted">
									{t.firstText}
								</Dialog.Description>
							)}
							<FormField label={t.name} required error={nameError}>
								{(props) => (
									<input
										{...props}
										required
										maxLength={120}
										className={cn(controlClass, tap)}
										value={name}
										onChange={(e) => {
											setName(e.target.value);
											setNameError("");
										}}
									/>
								)}
							</FormField>
							<FormField label={t.parent}>
								{(props) => (
									<Select
										{...props}
										className={cn(tap, "mt-1.5")}
										value={inside}
										onChange={(e) => {
											setInside(e.target.value);
											setNameError("");
										}}
									>
										<option value="">{t.root}</option>
										{parents.map(({ id, label }) => (
											<option key={id} value={id}>
												{label}
											</option>
										))}
									</Select>
								)}
							</FormField>
							{upload && (
								<div className="flex items-center gap-3">
									<Picture url={preview} className="size-18" />
									<div className="grid min-w-0 flex-1 gap-2">
										<ImagePicker
											image={image}
											shown={!!preview}
											label={t.file}
											hint={t.hint}
											ru={russian}
											onSelect={() => setError("")}
											onRemove={() => setRemoved(true)}
										/>
									</div>
								</div>
							)}
							{error && (
								<p role="alert" className="m-0 type-small text-danger">
									{error}
								</p>
							)}
							<div className="mt-1 flex flex-wrap gap-2">
								<Dialog.Close
									render={
										<Button
											variant="secondary"
											className={cn(tap, "flex-[1_1_9rem]")}
										/>
									}
								>
									{t.cancel}
								</Dialog.Close>
								<Button
									type="submit"
									disabled={uploading}
									className={cn(tap, "flex-[1_1_9rem]")}
								>
									{busy
										? t.saving
										: uploading
											? t.uploading
											: category
												? t.save
												: t.create}
								</Button>
							</div>
						</fieldset>
					</form>
				</Dialog.Popup>
			</Dialog.Portal>
		</Dialog.Root>
	);
}

function RemoveCategory({
	store,
	t,
	category,
	parent,
	onClose,
	finalFocus,
}: {
	store: Store;
	t: typeof uz;
	category: Category;
	/** Other categories are inside this one. */
	parent: boolean;
	onClose: () => void;
	finalFocus: () => HTMLElement | null;
}) {
	const client = useQueryClient();
	const online = useOnline();
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	const working = useRef(false);
	const removed = useRef(false);
	async function remove() {
		if (working.current) return;
		working.current = true;
		setBusy(true);
		setError("");
		try {
			await changePart(
				"DELETE",
				store.store_id,
				`categories/${category.id}`,
				category.version ?? "",
			).catch((e) => {
				// An answer that was lost earlier leaves nothing to delete.
				if (!(e instanceof ApiError) || e.status !== 404) throw e;
			});
			removed.current = true;
			await client.refetchQueries({ queryKey: categoriesKey(store) });
			onClose();
		} catch (e) {
			if (e instanceof ApiError && e.status === 422) setError(t.used);
			else setError(explain(e, t));
			if (e instanceof ApiError && e.status === 409)
				void client.invalidateQueries({ queryKey: categoriesKey(store) });
		} finally {
			working.current = false;
			setBusy(false);
		}
	}
	return (
		<ConfirmDialog
			tone="danger"
			title={t.removeTitle(category.display_name ?? category.name)}
			text={parent ? t.hasChildren : t.removeText}
			error={error}
			busy={busy || !online}
			confirmDisabled={parent}
			cancel={t.back}
			confirm={busy ? t.removing : t.remove}
			onCancel={onClose}
			onConfirm={() => void remove()}
			// The button of a deleted category is gone.
			finalFocus={() => (removed.current ? finalFocus() : true)}
		/>
	);
}

/** The tabs of the product pages, with the actions of the open one. */
export function CatalogBar({
	ru,
	permissions,
	hidden,
	busy,
	onRefresh,
	children,
}: {
	ru: boolean;
	permissions?: string[];
	hidden?: string[];
	busy: boolean;
	onRefresh: () => void;
	/** The create button. */
	children?: ReactNode;
}) {
	return (
		<div className="flex flex-wrap items-center justify-between gap-3">
			<PageTabs
				pages={productPages}
				className="mb-0 max-md:w-full"
				ru={ru}
				permissions={permissions}
				hidden={hidden}
				waiting={false}
			/>
			<div className="ms-auto flex items-center gap-2 md:gap-3">
				<Button
					variant="secondary"
					className="min-h-(--size-tap) max-md:w-(--size-tap) max-md:p-0"
					disabled={busy}
					onClick={onRefresh}
				>
					<RefreshCw
						aria-hidden="true"
						size={16}
						strokeWidth={1.8}
						className={busy ? "motion-safe:animate-spin" : undefined}
					/>
					<span className="max-md:sr-only">
						{ru ? "Обновить" : "Yangilash"}
					</span>
				</Button>
				{children}
			</div>
		</div>
	);
}

type Open =
	| { action: "create"; parent: string }
	| { action: "edit" | "remove"; id: string };
/** The categories of the store as a tree. */
export function Categories({
	store,
	ru: russian,
	compact = false,
}: {
	store: Store;
	ru: boolean;
	compact?: boolean;
}) {
	const t = russian ? ru : uz;
	const categories = useCategories(store, true, russian ? "ru" : "uz-Latn");
	useLoading(categories.isPending);
	const [open, setOpen] = useState<Open>();
	const add = useRef<HTMLButtonElement>(null);
	const canWrite = !!store.permissions?.includes("catalog.write");
	const items = categories.data ?? [];
	const target =
		open && open.action !== "create"
			? items.find(({ id }) => id === open.id)
			: undefined;
	const close = () => setOpen(undefined);
	const icon = "size-(--size-tap) p-0";
	return (
		<div className="grid min-w-0 gap-4">
			{compact ? (
				<div className="flex justify-end">
					{canWrite && (
						<Button
							ref={add}
							size="sm"
							variant="secondary"
							disabled={!categories.data}
							onClick={() => setOpen({ action: "create", parent: "" })}
						>
							<Plus aria-hidden="true" size={16} />
							{t.add}
						</Button>
					)}
				</div>
			) : (
				<CatalogBar
					hidden={store.hidden_sections}
					ru={russian}
					permissions={store.permissions}
					busy={categories.isFetching}
					onRefresh={() => void categories.refetch()}
				>
					{canWrite && (
						<Button
							ref={add}
							className="min-h-(--size-tap) max-md:px-3"
							disabled={!categories.data}
							onClick={() => setOpen({ action: "create", parent: "" })}
						>
							<Plus aria-hidden="true" size={18} className="max-md:hidden" />
							{t.add}
						</Button>
					)}
				</CatalogBar>
			)}

			{categories.isError ? (
				<ErrorState
					title={
						categories.error instanceof ApiError &&
						categories.error.status === 403
							? t.denied
							: t.loadFailed
					}
					retry={t.retry}
					onRetry={() => void categories.refetch()}
				/>
			) : categories.isPending ? null : !items.length ? (
				<EmptyState
					title={t.empty}
					text={canWrite ? t.emptyText : undefined}
					icon={<FolderTree size={24} strokeWidth={1.8} />}
				/>
			) : (
				<ul className="m-0 list-none divide-y divide-divider rounded-md border border-divider bg-panel p-0 shadow-card">
					{tree(items).map(({ category, depth }) => (
						<li
							key={category.id}
							className={cn(
								"flex items-center gap-3 py-2 pe-2",
								compact && "flex-wrap",
							)}
							// Deep levels keep room for the name on a phone.
							style={{
								paddingInlineStart: `${0.75 + Math.min(depth, 4) * 1.25}rem`,
							}}
						>
							<Picture url={category.image_url} className="size-11" />
							<span className="min-w-0 flex-1 font-semibold wrap-anywhere">
								{category.display_name ?? category.name}
							</span>
							{canWrite && (
								<span
									className={cn(
										"flex shrink-0",
										compact && "w-full flex-wrap justify-end gap-1",
									)}
								>
									<Button
										variant="ghost"
										className={
											compact ? "min-h-(--size-tap) px-2 type-small" : icon
										}
										aria-label={t.addInside(
											category.display_name ?? category.name,
										)}
										onClick={() =>
											setOpen({ action: "create", parent: category.id })
										}
									>
										<Plus aria-hidden="true" size={18} />
										{compact && t.add}
									</Button>
									<Button
										variant="ghost"
										className={
											compact ? "min-h-(--size-tap) px-2 type-small" : icon
										}
										aria-label={t.editOne(
											category.display_name ?? category.name,
										)}
										onClick={() => setOpen({ action: "edit", id: category.id })}
									>
										<Pencil aria-hidden="true" size={17} />
										{compact && (russian ? "Изменить" : "Tahrirlash")}
									</Button>
									<Button
										variant="ghost"
										className={cn(
											compact ? "min-h-(--size-tap) px-2 type-small" : icon,
											"text-danger",
										)}
										aria-label={t.removeOne(
											category.display_name ?? category.name,
										)}
										onClick={() =>
											setOpen({ action: "remove", id: category.id })
										}
									>
										<Trash2 aria-hidden="true" size={17} />
										{compact && t.remove}
									</Button>
								</span>
							)}
						</li>
					))}
				</ul>
			)}
			{open?.action === "create" && (
				<CategoryDialog
					store={store}
					ru={russian}
					categories={items}
					parent={open.parent}
					onClose={close}
				/>
			)}
			{open?.action === "edit" && target && (
				<CategoryDialog
					store={store}
					ru={russian}
					categories={items}
					category={target}
					onClose={close}
				/>
			)}
			{open?.action === "remove" && target && (
				<RemoveCategory
					store={store}
					t={t}
					category={target}
					parent={items.some(({ parent_id }) => parent_id === target.id)}
					onClose={close}
					finalFocus={() => add.current}
				/>
			)}
		</div>
	);
}
