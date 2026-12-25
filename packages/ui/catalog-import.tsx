import { useQueryClient } from "@tanstack/react-query";
import { FileSpreadsheet } from "lucide-react";
import { type ChangeEvent, useId, useRef, useState } from "react";
import { Button } from "./button";
import { categoryPaths, useCategories } from "./categories";
import { controlClass, Select } from "./components";
import { useWarehouses } from "./product-stock";
import { limitText, PlanLink, refusalOf } from "./plan-limit";
import { ApiError, type PlanRefusal, request, type Store } from "./session";
import { Notice } from "./states";

type Mode = "create" | "update";
type Row = {
	line: number;
	group?: string;
	name?: string;
	sku: string;
	price_minor?: string;
	stock?: string;
	options?: Record<string, string>;
};
type Current = {
	current_price_minor?: string;
	current_stock?: string;
	reserved?: string;
};
type Preview = {
	rows: Row[];
	issues: { line: number; code: string }[];
	current: Current[];
	token?: string;
	/** The limit that refuses these rows now. */
	plan?: PlanRefusal;
};
const headers = {
	create:
		"group,name,unit,sku,barcode,price,stock,option1,value1,option2,value2\nshirt,Paxta ko‘ylak,dona,SHIRT-S,,50000,5,Rang,Oq,O‘lcham,S\nshirt,Paxta ko‘ylak,dona,SHIRT-M,,50000,8,Rang,Oq,O‘lcham,M\n",
	update: "sku,price,stock\nSHIRT-S,55000,7\n",
};
const issues: Record<string, [string, string]> = {
	FILE: [
		"Fayl formati, hajmi yoki qatorlar sonini tekshiring (1 MB, 100 qator, bitta varaq, formulalarsiz).",
		"Проверьте формат, размер или число строк (1 МБ, 100 строк, один лист, без формул).",
	],
	HEADER: [
		"Ustun nomlari shablonga mos emas.",
		"Заголовки не соответствуют шаблону.",
	],
	CATEGORY: [
		"Kategoriya tanlanmagan yoki topilmadi.",
		"Категория не выбрана или не найдена.",
	],
	WAREHOUSE: ["Qoldiq uchun omborni tanlang.", "Выберите склад для остатка."],
	STOCK_PERMISSION: [
		"Bu ombordagi qoldiqni o‘zgartirishga ruxsat yo‘q.",
		"Нет права менять остаток этого склада.",
	],
	PRODUCT: [
		"Mahsulot nomi, birlik yoki shtrix-kod noto‘g‘ri.",
		"Некорректные название, единица или штрихкод.",
	],
	OPTION: [
		"Variant xususiyati va qiymatini to‘ldiring.",
		"Заполните название и значение свойства.",
	],
	GROUP: [
		"Bitta guruhdagi nom, birlik va xususiyatlar bir xil bo‘lishi kerak.",
		"В одной группе название, единица и свойства должны совпадать.",
	],
	COMBINATION: [
		"Bir xil variant takrorlangan.",
		"Комбинация вариантов повторяется.",
	],
	SKU: ["Mahsulot kodi noto‘g‘ri.", "Некорректный код товара."],
	DUPLICATE_SKU: [
		"Mahsulot kodi faylda takrorlangan.",
		"Код товара повторяется в файле.",
	],
	SKU_EXISTS: [
		"Bu kodli mahsulot do‘konda bor. Yangilash rejimidan foydalaning.",
		"Товар с этим кодом уже есть. Используйте режим обновления.",
	],
	SKU_RETIRED: [
		"Bu kod oldin boshqa mahsulotda ishlatilgan. Boshqa kod yozing.",
		"Этот код раньше был у другого товара. Укажите другой.",
	],
	SKU_MISSING: [
		"Bu kodli mahsulot do‘konda topilmadi.",
		"Товар с этим кодом не найден.",
	],
	ARCHIVED: [
		"Arxivdagi mahsulot o‘zgartirilmaydi.",
		"Архивный товар не изменяется.",
	],
	PRICE: ["Narx noto‘g‘ri; so‘mda, kamida 0.", "Некорректная цена в сумах."],
	STOCK: ["Qoldiq noto‘g‘ri.", "Некорректный остаток."],
	RESERVED: [
		"Qoldiq band qilingan miqdordan kam.",
		"Остаток ниже забронированного.",
	],
	EMPTY_UPDATE: ["Narx yoki qoldiq kiriting.", "Укажите цену или остаток."],
	EMPTY: ["Fayl bo‘sh.", "Файл пуст."],
};
function price(minor?: string) {
	if (minor === undefined || minor === null) return "—";
	const value = BigInt(minor),
		whole = value / 100n,
		fraction = value % 100n;
	return (
		whole.toLocaleString("ru-RU") +
		(fraction ? "." + fraction.toString().padStart(2, "0") : "")
	);
}

export function CatalogImport({ store, ru }: { store: Store; ru: boolean }) {
	const t = (uz: string, russian: string) => (ru ? russian : uz);
	const client = useQueryClient();
	const fieldID = useId();
	const dialog = useRef<HTMLDialogElement>(null);
	const input = useRef<HTMLInputElement>(null);
	const working = useRef(false);
	const [opened, setOpened] = useState(false);
	const [mode, setMode] = useState<Mode>("create");
	const [category, setCategory] = useState("");
	const [warehouse, setWarehouse] = useState("");
	const [file, setFile] = useState<File>();
	const [preview, setPreview] = useState<Preview>();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [refusal, setRefusal] = useState<PlanRefusal>();
	const [result, setResult] = useState<number>();
	const canStock = !!store.permissions?.includes("inventory.adjust");
	const categories = useCategories(
		store,
		opened && mode === "create",
		ru ? "ru" : "uz-Latn",
	);
	const warehouses = useWarehouses(store, opened && canStock);
	const reset = () => {
		setPreview(undefined);
		setError("");
		setRefusal(undefined);
		setResult(undefined);
	};
	function choose(e: ChangeEvent<HTMLInputElement>) {
		reset();
		const selected = e.currentTarget.files?.[0];
		if (!selected) return setFile(undefined);
		if (
			!/\.(xlsx|csv)$/i.test(selected.name) ||
			selected.size > 1024 * 1024 ||
			!selected.size
		) {
			setFile(undefined);
			setError(
				t("Faqat 1 MB gacha XLSX yoki CSV.", "Только XLSX или CSV до 1 МБ."),
			);
			return;
		}
		setFile(selected);
	}
	function download() {
		const url = URL.createObjectURL(
			new Blob(["\ufeff", headers[mode]], { type: "text/csv;charset=utf-8" }),
		);
		const a = document.createElement("a");
		a.href = url;
		a.download =
			mode === "create" ? "tijoratchi-import.csv" : "tijoratchi-update.csv";
		a.click();
		setTimeout(() => URL.revokeObjectURL(url), 1000);
	}
	async function run(action: "preview" | "commit") {
		if (!file || working.current) return;
		working.current = true;
		setBusy(true);
		setError("");
		setRefusal(undefined);
		const q = new URLSearchParams({
			mode,
			format: file.name.toLowerCase().endsWith(".xlsx") ? "xlsx" : "csv",
			category,
			warehouse,
			...(action === "commit" && preview?.token
				? { token: preview.token }
				: {}),
		});
		const path = `stores/${encodeURIComponent(store.store_id)}/catalog-import/${action}?${q}`;
		try {
			if (action === "preview") {
				setPreview(undefined);
				const answer = await request<Preview>(path, {
					method: "POST",
					body: file,
					headers: { "Content-Type": "application/octet-stream" },
				});
				setPreview(answer);
				setRefusal(answer.plan);
			} else {
				const answer = await request<{ rows: number }>(path, {
					method: "POST",
					body: file,
					headers: { "Content-Type": "application/octet-stream" },
				});
				setResult(answer.rows);
				setPreview(undefined);
				setFile(undefined);
				if (input.current) input.current.value = "";
				await client.invalidateQueries({
					queryKey: ["products", store.store_id],
				});
				await client.invalidateQueries({
					queryKey: ["product", store.store_id],
				});
				await client.invalidateQueries({ queryKey: ["stock", store.store_id] });
			}
		} catch (e) {
			// The server saved nothing, so the checked rows stay.
			const refused = refusalOf(e);
			if (refused) return setRefusal(refused);
			setPreview(undefined);
			setError(
				action === "commit"
					? t(
							"Natijani tasdiqlab bo‘lmadi. Qayta tekshiring; bir xil faylni ko‘r-ko‘rona qayta import qilmang.",
							"Результат не подтверждён. Повторите проверку, не импортируйте файл вслепую.",
						)
					: e instanceof ApiError && e.status === 403
						? t("Import qilishga ruxsat yo‘q.", "Нет права на импорт.")
						: t("Faylni tekshirib bo‘lmadi.", "Не удалось проверить файл."),
			);
		} finally {
			working.current = false;
			setBusy(false);
		}
	}
	const title = t("Excel importi", "Импорт Excel");
	return (
		<>
			<Button
				type="button"
				variant="secondary"
				onClick={() => {
					setOpened(true);
					dialog.current?.showModal();
				}}
				className="min-h-(--size-tap)"
			>
				<FileSpreadsheet size={16} aria-hidden="true" />
				{t("Import", "Импорт")}
			</Button>
			<dialog
				ref={dialog}
				aria-label={title}
				onCancel={(e) => {
					if (working.current) e.preventDefault();
				}}
				onClose={() => {
					setOpened(false);
					reset();
					setFile(undefined);
					if (input.current) input.current.value = "";
				}}
				className="fixed inset-0 m-auto max-h-[90dvh] w-[min(760px,calc(100%-24px))] max-w-none overflow-y-auto rounded-md border border-divider bg-panel p-4 text-ink shadow-pop backdrop:bg-black/40 md:p-5"
			>
				<div className="grid gap-4">
					<h2 className="m-0 type-title-lg">{title}</h2>
					<p className="m-0 text-muted type-small">
						{t(
							"XLSX yoki CSV · 100 qatordan oshmasin. Avval tekshiring, keyin saqlang.",
							"XLSX или CSV · Не более 100 строк. Сначала проверка, затем сохранение.",
						)}
					</p>
					<label
						htmlFor={fieldID + "-mode"}
						className="grid gap-1 type-small font-semibold"
					>
						{t("Rejim", "Режим")}
						<Select
							id={fieldID + "-mode"}
							value={mode}
							disabled={busy}
							onChange={(e) => {
								setMode(e.target.value as Mode);
								setFile(undefined);
								if (input.current) input.current.value = "";
								reset();
							}}
						>
							<option value="create">
								{t("Yangi mahsulotlar (qoralama)", "Новые товары (черновики)")}
							</option>
							<option value="update">
								{t(
									"Mahsulot kodi bo‘yicha narx va qoldiqni yangilash",
									"Обновить цену и остаток по коду товара",
								)}
							</option>
						</Select>
					</label>
					<div className="grid gap-3 sm:grid-cols-2">
						{mode === "create" && (
							<label
								htmlFor={fieldID + "-category"}
								className="grid gap-1 type-small font-semibold"
							>
								{t("Kategoriya", "Категория")}
								<Select
									id={fieldID + "-category"}
									value={category}
									disabled={busy}
									onChange={(e) => {
										setCategory(e.target.value);
										reset();
									}}
								>
									<option value="">{t("Tanlang", "Выберите")}</option>
									{categoryPaths(categories.data ?? []).map((c) => (
										<option key={c.id} value={c.id}>
											{c.label}
										</option>
									))}
								</Select>
							</label>
						)}
						{canStock && (
							<label
								htmlFor={fieldID + "-warehouse"}
								className="grid gap-1 type-small font-semibold"
							>
								{t("Ombor (qoldiq bo‘lsa)", "Склад (если указан остаток)")}
								<Select
									id={fieldID + "-warehouse"}
									value={warehouse}
									disabled={busy}
									onChange={(e) => {
										setWarehouse(e.target.value);
										reset();
									}}
								>
									<option value="">{t("Tanlang", "Выберите")}</option>
									{warehouses.data?.map((w) => (
										<option key={w.id} value={w.id}>
											{w.name} · {w.branch_name}
										</option>
									))}
								</Select>
							</label>
						)}
					</div>
					<p className="m-0 text-muted type-small">
						{mode === "create"
							? t(
									"Bir group bir mahsulotning variantlarini birlashtiradi. Mahsulot kodi (sku ustuni) takrorlanmasin. Import sotuvga chiqarmaydi; mahsulot kodi va shtrix-kodni matn formatida saqlang.",
									"Один group объединяет варианты товара. Код товара (столбец sku) не должен повторяться. Импорт не выставляет товары на продажу; код товара и штрихкод храните как текст.",
								)
							: t(
									"Bo‘sh narx/qoldiq o‘zgarmaydi. Qoldiq fizik umumiy son; qo‘shimcha son emas.",
									"Пустая цена/остаток не меняются. Остаток — физическое общее количество, не прибавление.",
								)}
					</p>
					<div className="flex flex-wrap gap-2 items-center">
						<Button
							type="button"
							variant="secondary"
							onClick={download}
							disabled={busy}
						>
							{t("CSV shablonini yuklash", "Скачать шаблон CSV")}
						</Button>
						<label className="grid gap-1 grow type-small font-semibold">
							{t("Fayl", "Файл")}
							<input
								ref={input}
								type="file"
								accept=".xlsx,.csv"
								className={controlClass}
								onChange={choose}
								disabled={busy}
							/>
						</label>
					</div>
					{error && (
						<p role="alert" className="m-0 text-danger text-sm">
							{error}
						</p>
					)}
					{refusal && (
						<Notice
							tone="warning"
							title={limitText(refusal, ru)}
							action={<PlanLink ru={ru} />}
						>
							<span>
								{t(
									"Hech narsa saqlanmadi. Fayl va tekshiruv natijasi shu yerda turibdi.",
									"Ничего не сохранено. Файл и результат проверки остались здесь.",
								)}
							</span>
						</Notice>
					)}
					{result !== undefined && (
						<output className="rounded-sm bg-panel-sunken p-3 text-success">
							{result} {t("qator saqlandi.", "строк сохранено.")}
						</output>
					)}
					{preview && (
						<section className="grid gap-2">
							<h3 className="m-0 type-heading">
								{t("Tekshiruv natijasi", "Результат проверки")} ·{" "}
								{preview.rows.length}
							</h3>
							{preview.issues.length > 0 && (
								<ul className="m-0 p-3 rounded-sm bg-panel-sunken text-danger text-sm list-none grid gap-1">
									{preview.issues.map((e, i) => (
										<li key={`${e.line}-${i}`}>
											{e.line ? e.line + ". " : ""}
											{issues[e.code]?.[ru ? 1 : 0] ?? e.code}
										</li>
									))}
								</ul>
							)}
							{preview.rows.map((row, i) => (
								<div
									key={row.line}
									className="grid gap-1 rounded-sm border border-divider p-2 text-sm sm:grid-cols-3"
								>
									<span className="min-w-0 break-all">
										<strong>
											{row.line}. {row.name ?? row.sku}
										</strong>
										<br />
										{row.name && row.sku}
										{row.options &&
											Object.entries(row.options).map(
												([k, v]) => ` · ${k}: ${v}`,
											)}
									</span>
									<span>
										{t("Narx", "Цена")}:{" "}
										{mode === "update" && row.price_minor !== undefined && (
											<>{price(preview.current[i]?.current_price_minor)} → </>
										)}
										{price(row.price_minor)}
									</span>
									<span>
										{t("Qoldiq", "Остаток")}:{" "}
										{mode === "update" && row.stock !== undefined && (
											<>{preview.current[i]?.current_stock ?? "—"} → </>
										)}
										{row.stock ?? "—"}
									</span>
								</div>
							))}
						</section>
					)}
					<div className="flex flex-wrap justify-end gap-2 border-t border-divider pt-3">
						<Button
							type="button"
							variant="secondary"
							disabled={busy}
							onClick={() => dialog.current?.close()}
						>
							{t("Yopish", "Закрыть")}
						</Button>
						<Button
							type="button"
							disabled={busy || !file || (mode === "create" && !category)}
							variant="secondary"
							onClick={() => void run("preview")}
						>
							{busy
								? t("Bajarilmoqda…", "Выполняется…")
								: t("Tekshirish", "Проверить")}
						</Button>
						<Button
							type="button"
							disabled={
								busy ||
								!!refusal ||
								!preview?.token ||
								preview.issues.length > 0
							}
							onClick={() => void run("commit")}
						>
							{t("Tasdiqlab saqlash", "Подтвердить и сохранить")}
						</Button>
					</div>
				</div>
			</dialog>
		</>
	);
}
