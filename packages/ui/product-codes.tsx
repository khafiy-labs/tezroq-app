import { ChevronDown } from "lucide-react";
import { type ReactNode, useId } from "react";
import { cn } from "./cn";
import { controlClass, FormField } from "./components";

const uz = {
	title: "Qo‘shimcha sozlamalar",
	hint: "Odatda kerak bo‘lmaydi",
	hasError: "Xato bor",
	text: "Ixtiyoriy. Mahsulot kodini bo‘sh qoldirsangiz, uni o‘zimiz beramiz.",
	code: "Mahsulot kodi",
	codeExample: "Avtomatik beriladi",
	barcode: "Shtrix-kod",
	barcodeExample: "Skanerlang yoki yozing",
};
const ru: typeof uz = {
	title: "Дополнительные настройки",
	hint: "Обычно не нужны",
	hasError: "Есть ошибка",
	text: "Необязательно. Если оставить код товара пустым, мы создадим его сами.",
	code: "Код товара",
	codeExample: "Создаётся автоматически",
	barcode: "Штрихкод",
	barcodeExample: "Введите или отсканируйте",
};
/** Names of the codes. Use them only in the settings that the seller opened. */
export const codeNames = (russian: boolean) => {
	const { code, barcode } = russian ? ru : uz;
	return { code, barcode };
};

/** A card that stays closed until the seller opens it. */
export function ExtraSettings({
	ru: russian,
	open,
	wrong,
	onOpen,
	children,
}: {
	ru: boolean;
	open: boolean;
	/** A field inside has an error. */
	wrong?: boolean;
	onOpen: (open: boolean) => void;
	children: ReactNode;
}) {
	const t = russian ? ru : uz;
	const id = useId();
	return (
		<section className="grid min-w-0 gap-4 rounded-md border border-divider bg-panel p-4 shadow-card md:p-5">
			<h2 className="m-0">
				<button
					type="button"
					aria-expanded={open}
					aria-controls={id}
					className="flex min-h-(--size-tap) w-full items-center justify-between gap-3 border-0 bg-transparent p-0 text-start"
					onClick={() => onOpen(!open)}
				>
					<span className="grid min-w-0 gap-0.5">
						<span className="type-heading text-ink">{t.title}</span>
						<span
							className={cn(
								"type-small",
								wrong && !open ? "text-danger" : "text-muted",
							)}
						>
							{wrong && !open ? t.hasError : t.hint}
						</span>
					</span>
					<ChevronDown
						aria-hidden="true"
						size={18}
						className={cn("shrink-0 text-muted", open && "rotate-180")}
					/>
				</button>
			</h2>
			<div id={id} hidden={!open} className={cn(open && "grid gap-4")}>
				{open && children}
			</div>
		</section>
	);
}

export type CodeRow = {
	key: string;
	/** Name of the variant. It is empty for a product without variants. */
	name: string;
	sku: string;
	barcode: string;
	/** The code on the server. An empty field takes it again. */
	saved?: string;
	error?: string;
};
/** The product code and the barcode of each variant. */
export function ProductCodes({
	ru: russian,
	rows,
	onChange,
}: {
	ru: boolean;
	rows: CodeRow[];
	onChange: (key: string, change: { sku?: string; barcode?: string }) => void;
}) {
	const t = russian ? ru : uz;
	const control = cn(
		controlClass,
		"min-h-(--size-tap) font-mono placeholder:font-sans",
	);
	return (
		<>
			<p className="m-0 type-small text-muted">{t.text}</p>
			{rows.map(({ key, name, sku, barcode, saved, error }) => (
				<div
					key={key}
					className={cn(
						"grid min-w-0 gap-3",
						name && "border-t border-divider pt-4",
					)}
				>
					{name && (
						<h3 className="m-0 type-body-strong wrap-anywhere text-ink">
							{name}
						</h3>
					)}
					<div className="grid items-start gap-4 md:grid-cols-2">
						<FormField label={t.code} error={error}>
							{(props) => (
								<input
									{...props}
									aria-label={name ? `${name} ${t.code}` : undefined}
									autoCapitalize="off"
									autoComplete="off"
									spellCheck={false}
									className={control}
									placeholder={t.codeExample}
									value={sku}
									onChange={(e) => onChange(key, { sku: e.target.value })}
									onBlur={() => {
										if (saved && !sku.trim()) onChange(key, { sku: saved });
									}}
								/>
							)}
						</FormField>
						<FormField label={t.barcode}>
							{(props) => (
								<input
									{...props}
									aria-label={name ? `${name} ${t.barcode}` : undefined}
									inputMode="numeric"
									autoComplete="off"
									className={control}
									placeholder={t.barcodeExample}
									value={barcode}
									onChange={(e) => onChange(key, { barcode: e.target.value })}
									onKeyDown={(e) => {
										// A barcode scanner types Enter after the code.
										if (e.key === "Enter") e.preventDefault();
									}}
								/>
							)}
						</FormField>
					</div>
				</div>
			))}
		</>
	);
}
