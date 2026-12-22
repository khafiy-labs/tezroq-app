import { Menu } from "@base-ui/react/menu";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Archive, Copy, Ellipsis, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "./button";
import { cn } from "./cn";
import { ConfirmDialog, controlClass, FormField } from "./components";
import {
	archiveProduct,
	copyProduct,
	deleteProduct,
	versionConflict,
	type Detail,
} from "./product-save";
import { ApiError, useOnline, type Store } from "./session";

const uz = {
	more: "Boshqa amallar",
	copy: "Nusxalash",
	archive: "Arxivlash",
	remove: "O‘chirish",
	cancel: "Bekor qilish",
	back: "Qaytish",
	working: "Bajarilmoqda…",
	copyTitle: (name: string) => `«${name}» nusxasini yaratish`,
	copyText:
		"Nusxa qoralama bo‘lib saqlanadi. SKU takrorlanmasligi uchun boshiga prefiks qo‘shiladi. Narx, shtrix-kod va qo‘shimchalar ko‘chirilmaydi.",
	copyUnsaved: "Saqlanmagan o‘zgarishlar nusxaga kirmaydi va yo‘qoladi.",
	copyConfirm: "Nusxa yaratish",
	prefix: "SKU prefiksi",
	required: "Majburiy maydon",
	newSku: (sku: string, more: number) =>
		`Yangi SKU: ${sku}${more ? ` va yana ${more} ta` : ""}`,
	taken: (sku: string) => `${sku} do‘konda bor. Boshqa prefiks yozing`,
	archiveTitle: (name: string) => `«${name}»ni arxivlaysizmi?`,
	archiveLive: "Mahsulot vitrinadan yo‘qoladi.",
	archiveText:
		"Uni arxivdan qaytarib bo‘lmaydi, qayta sotish uchun nusxa yaratasiz.",
	archiveUnsaved: "Saqlanmagan o‘zgarishlar yo‘qoladi.",
	removeTitle: (name: string) => `«${name}» qoralamasini o‘chirasizmi?`,
	removeText:
		"Kiritilgan ma’lumot va rasmlar o‘chadi. Ularni tiklab bo‘lmaydi.",
	used: "Mahsulotda qoldiq yoki buyurtma bor, uni o‘chirib bo‘lmaydi. Arxivlang",
	changed: "Mahsulot shu orada o‘zgardi. Qayta urinib ko‘ring",
};
const ru: typeof uz = {
	more: "Другие действия",
	copy: "Копировать",
	archive: "В архив",
	remove: "Удалить",
	cancel: "Отмена",
	back: "Назад",
	working: "Выполняется…",
	copyTitle: (name) => `Создать копию «${name}»`,
	copyText:
		"Копия сохранится как черновик. Чтобы SKU не повторялся, в начало добавится префикс. Цена, штрихкод и дополнения не копируются.",
	copyUnsaved: "Несохранённые изменения не войдут в копию и пропадут.",
	copyConfirm: "Создать копию",
	prefix: "Префикс SKU",
	required: "Обязательное поле",
	newSku: (sku, more) => `Новый SKU: ${sku}${more ? ` и ещё ${more}` : ""}`,
	taken: (sku) => `${sku} уже есть в магазине. Введите другой префикс`,
	archiveTitle: (name) => `Перенести «${name}» в архив?`,
	archiveLive: "Товар исчезнет с витрины.",
	archiveText:
		"Вернуть его из архива нельзя. Чтобы продавать снова, создайте копию.",
	archiveUnsaved: "Несохранённые изменения пропадут.",
	removeTitle: (name) => `Удалить черновик «${name}»?`,
	removeText: "Введённые данные и фото удалятся. Восстановить их нельзя.",
	used: "У товара есть остаток или заказ, его нельзя удалить. Перенесите его в архив",
	changed: "Товар за это время изменился. Попробуйте ещё раз",
};

/** Opens the saved product again, for example as an archived one. */
export function useReopen(store: string) {
	const client = useQueryClient();
	const navigate = useNavigate();
	return async (id: string) => {
		await client.invalidateQueries({ queryKey: ["product", store, id] });
		await navigate({ to: `/products/${id}`, ignoreBlocker: true });
		// The dialog and its button are gone.
		document.getElementById("content")?.focus();
	};
}

type Action = "copy" | "archive" | "remove";
/** Copy, archive and delete, each with its dialog. A phone shows them in a menu. */
export function ProductActions({
	store,
	product,
	ru: russian,
	disabled,
	unsaved,
	explain,
	onConflict,
}: {
	store: Store;
	/** The product that the employee saw, with its version. */
	product: Detail;
	ru: boolean;
	disabled?: boolean;
	/** The page has changes that these actions lose. */
	unsaved?: boolean;
	explain: (error: unknown) => string;
	/** Another employee changed the product. Without it the product loads again. */
	onConflict?: () => void;
}) {
	const t = russian ? ru : uz;
	const client = useQueryClient();
	const navigate = useNavigate();
	const reopen = useReopen(store.store_id);
	const online = useOnline();
	const [open, setOpen] = useState<Action>();
	const [prefix, setPrefix] = useState("");
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	const working = useRef(false);
	const more = useRef<HTMLButtonElement>(null);
	/** SKU prefixes whose copy can exist, because the answer was lost. */
	const unsure = useRef(new Set<string>());

	const { id, name, status } = product;
	const skus = (product.variants ?? []).map(({ sku }) => sku).sort();
	const typed = prefix.trim().replace(/-+$/, "");
	const actions = [
		// The server cannot copy a product without a SKU.
		...(skus.length ? [{ key: "copy", label: t.copy, icon: Copy }] : []),
		...(status !== "archived"
			? [{ key: "archive", label: t.archive, icon: Archive }]
			: []),
		...(status === "draft"
			? [{ key: "remove", label: t.remove, icon: Trash2 }]
			: []),
	] as { key: Action; label: string; icon: typeof Copy }[];

	function show(action: Action) {
		setError("");
		setPrefix("");
		setOpen(action);
	}
	async function run(action: Action) {
		if (action === "copy") {
			const start = `${typed}-`;
			try {
				const copy = await copyProduct(
					store.store_id,
					product,
					start,
					unsure.current.has(start),
				);
				return navigate({ to: `/products/${copy}`, ignoreBlocker: true });
			} catch (e) {
				if (!(e instanceof ApiError) || e.status === 0 || e.status >= 500)
					unsure.current.add(start);
				throw e;
			}
		}
		if (action === "archive") {
			await archiveProduct(store.store_id, product);
			return reopen(id);
		}
		await deleteProduct(store.store_id, product);
		return navigate({ to: "/products", ignoreBlocker: true });
	}
	async function confirm() {
		if (!open || working.current) return;
		if (open === "copy" && !typed) return setError(t.required);
		working.current = true;
		setBusy(true);
		setError("");
		try {
			await run(open);
			setOpen(undefined);
		} catch (e) {
			const code = e instanceof ApiError ? e.code : undefined;
			if (code === versionConflict) {
				if (onConflict) {
					setOpen(undefined);
					onConflict();
				} else {
					setError(t.changed);
					void client.invalidateQueries({
						queryKey: ["product", store.store_id, id],
					});
				}
			} else if (code === "SKU_TAKEN" && e instanceof ApiError)
				setError(t.taken(e.fields[0]?.value ?? `${typed}-${skus[0]}`));
			else if (code === "VARIANT_USED") setError(t.used);
			else setError(explain(e));
		} finally {
			working.current = false;
			setBusy(false);
		}
	}
	if (!actions.length) return null;
	const dialog = {
		busy: busy || !online,
		finalFocus: () =>
			// The item of the menu is gone. A hidden button cannot take the focus.
			more.current?.offsetParent ? more.current : true,
		onCancel: () => setOpen(undefined),
		onConfirm: () => void confirm(),
	};
	return (
		<>
			<div className="flex gap-2 max-md:hidden">
				{actions.map(({ key, label }) => (
					<Button
						key={key}
						variant={key === "copy" ? "secondary" : "danger-soft"}
						className="min-h-(--size-tap)"
						disabled={disabled}
						onClick={() => show(key)}
					>
						{label}
					</Button>
				))}
			</div>
			<Menu.Root>
				<Menu.Trigger
					ref={more}
					disabled={disabled}
					aria-label={t.more}
					render={
						<Button
							variant="ghost"
							className="size-(--size-tap) p-0 text-ink md:hidden"
						/>
					}
				>
					<Ellipsis aria-hidden="true" size={22} />
				</Menu.Trigger>
				<Menu.Portal>
					<Menu.Positioner align="end" sideOffset={4} className="z-40">
						<Menu.Popup className="grid min-w-48 rounded-md border border-divider bg-panel-raised p-1 text-ink shadow-pop outline-none">
							{actions.map(({ key, label, icon: Icon }) => (
								<Menu.Item
									key={key}
									className={cn(
										"flex min-h-(--size-tap) cursor-pointer items-center gap-3 rounded-sm px-3 type-body outline-none data-highlighted:bg-panel-sunken",
										key !== "copy" && "text-danger",
									)}
									onClick={() => show(key)}
								>
									<Icon aria-hidden="true" size={18} strokeWidth={1.8} />
									{label}
								</Menu.Item>
							))}
						</Menu.Popup>
					</Menu.Positioner>
				</Menu.Portal>
			</Menu.Root>
			{open === "copy" && (
				<ConfirmDialog
					{...dialog}
					title={t.copyTitle(name)}
					text={[t.copyText, unsaved && t.copyUnsaved]
						.filter(Boolean)
						.join(" ")}
					cancel={t.cancel}
					confirm={busy ? t.working : t.copyConfirm}
				>
					<FormField
						label={t.prefix}
						required
						hint={t.newSku(`${typed || "…"}-${skus[0]}`, skus.length - 1)}
						error={error}
					>
						{(props) => (
							<input
								{...props}
								required
								autoCapitalize="characters"
								autoComplete="off"
								spellCheck={false}
								readOnly={busy}
								className={cn(controlClass, "min-h-(--size-tap) font-mono")}
								value={prefix}
								onChange={(e) => {
									setPrefix(e.target.value);
									setError("");
								}}
							/>
						)}
					</FormField>
				</ConfirmDialog>
			)}
			{open === "archive" && (
				<ConfirmDialog
					{...dialog}
					tone="danger"
					title={t.archiveTitle(name)}
					text={[
						status === "published" && t.archiveLive,
						t.archiveText,
						unsaved && t.archiveUnsaved,
					]
						.filter(Boolean)
						.join(" ")}
					error={error}
					cancel={t.back}
					confirm={busy ? t.working : t.archive}
				/>
			)}
			{open === "remove" && (
				<ConfirmDialog
					{...dialog}
					tone="danger"
					title={t.removeTitle(name)}
					text={t.removeText}
					error={error}
					cancel={t.back}
					confirm={busy ? t.working : t.remove}
				/>
			)}
		</>
	);
}
