import { Dialog } from "@base-ui/react/dialog";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type ComponentProps, useRef, useState } from "react";
import { Button } from "./button";
import { cn } from "./cn";
import { FormField, QuantityInput, SheetGrip, sheetClass } from "./components";
import { formatQuantity, parseQuantity } from "./format";
import { fromMicro, toMicro } from "./inputs";
import { unitAfter } from "./product-form";
import { savedOptions } from "./product-save";
import { attributesInOrder } from "./product-values";
import { ApiError, request, type Store } from "./session";

export type StockRow = {
	variant_id: string;
	product_name?: string;
	unit?: string;
	/** Option names and values in pairs. */
	combination?: string[];
	on_hand?: string;
	reserved?: string;
	available?: string;
};
/** The product, then what tells its variants apart: "Qora M". */
export function stockName(row: StockRow) {
	const options = savedOptions({ combination: row.combination ?? [] });
	const values = attributesInOrder(Object.keys(options)).map(
		(name) => options[name],
	);
	return {
		name: row.product_name ?? row.variant_id,
		details: values.join(" "),
	};
}
export function stockQuantity(value: string, unit = "", ru = false) {
	const text = formatQuantity(value.replace("-", ""));
	return `${value.startsWith("-") ? "−" : ""}${text} ${unitAfter(unit, ru)}`.trim();
}

type Kind = "receipt" | "issue" | "count";
const uz = {
	title: "Qoldiqni o‘zgartirish",
	onHand: "Omborda bor",
	reserved: "Band qilingan",
	available: "Sotish mumkin",
	kind: "Amal",
	receipt: "Kirim",
	issue: "Chiqim",
	count: "Sanoq",
	receiptLabel: "Nechta keldi",
	issueLabel: "Nechta chiqdi",
	countLabel: "Sanab chiqilgan miqdor",
	after: "Saqlangach omborda",
	wrong: "Miqdorni kiriting, masalan, 10",
	zero: "Miqdor noldan katta bo‘lsin",
	whole: "Butun son kiriting",
	tooMany: (free: string) =>
		`Sotish mumkin bo‘lganidan ko‘p. Ko‘pi bilan ${free}`,
	tooFew: (held: string) => `Band qilinganidan kam. Kamida ${held}`,
	save: "Saqlash",
	saving: "Saqlanmoqda…",
	cancel: "Yopish",
	changed: "Qoldiq shu orada o‘zgardi. Yangi miqdorga qarab, qayta urining",
	pending: "Oldingi so‘rov hali bajarilmoqda. Birozdan keyin qayta urining",
	forbidden:
		"Bu omborni o‘zgartirishga ruxsatingiz yo‘q. Do‘kon egasidan so‘rang",
	gone: "Mahsulot yoki ombor topilmadi. Sahifani yangilang",
	invalid: "Miqdor saqlanmadi. Uni tekshirib, tuzating",
	lost: "Javob kelmadi. Internetni tekshirib, qayta bosing. O‘zgarish ikki marta yozilmaydi",
	history: "Oxirgi o‘zgarishlar",
	noHistory: "Hali o‘zgarish yo‘q",
	historyFailed: "O‘zgarishlar tarixi yuklanmadi",
	loading: "Yuklanmoqda…",
	kinds: {
		receipt: "Kirim",
		issue: "Chiqim",
		count: "Sanoq",
		transfer: "Ko‘chirish",
		reserve: "Band qilindi",
		release: "Sotuvga qaytdi",
		handover: "Topshirildi",
		return: "Qaytarildi",
	} as Record<string, string>,
};
const ru: typeof uz = {
	title: "Изменить остаток",
	onHand: "Есть на складе",
	reserved: "Забронировано",
	available: "Можно продать",
	kind: "Операция",
	receipt: "Приход",
	issue: "Расход",
	count: "Пересчёт",
	receiptLabel: "Сколько поступило",
	issueLabel: "Сколько списать",
	countLabel: "Фактическое количество",
	after: "После сохранения на складе",
	wrong: "Введите количество, например 10",
	zero: "Количество должно быть больше нуля",
	whole: "Введите целое число",
	tooMany: (free) => `Больше, чем можно продать. Максимум ${free}`,
	tooFew: (held) => `Меньше, чем забронировано. Минимум ${held}`,
	save: "Сохранить",
	saving: "Сохранение…",
	cancel: "Закрыть",
	changed: "Остаток за это время изменился. Проверьте количество и повторите",
	pending: "Предыдущий запрос ещё выполняется. Повторите чуть позже",
	forbidden:
		"У вас нет права изменять этот склад. Обратитесь к владельцу магазина",
	gone: "Товар или склад не найден. Обновите страницу",
	invalid: "Количество не сохранено. Проверьте и исправьте его",
	lost: "Нет ответа. Проверьте интернет и повторите. Изменение не запишется дважды",
	history: "Последние изменения",
	noHistory: "Изменений пока нет",
	historyFailed: "Не удалось загрузить историю",
	loading: "Загрузка…",
	kinds: {
		receipt: "Приход",
		issue: "Расход",
		count: "Пересчёт",
		transfer: "Перемещение",
		reserve: "Забронировано",
		release: "Вернулось в продажу",
		handover: "Выдано",
		return: "Возврат",
	},
};
const kinds: Kind[] = ["receipt", "issue", "count"];
const wholeUnits = ["dona", "piece", "pcs"];

type Movement = {
	id: string;
	kind: string;
	hand_delta: string;
	reserved_delta: string;
	created_at: string;
};
function History({
	path,
	row,
	warehouse,
	t,
	russian,
}: {
	path: string;
	row: StockRow;
	warehouse: string;
	t: typeof uz;
	russian: boolean;
}) {
	const history = useQuery({
		queryKey: ["movements", path, warehouse, row.variant_id],
		retry: false,
		gcTime: 0,
		queryFn: ({ signal }) =>
			request<{ items: Movement[] }>(
				`${path}/movements?${new URLSearchParams({
					warehouse_id: warehouse,
					variant_id: row.variant_id,
					order: "desc",
					limit: "5",
				})}`,
				{ signal },
			),
	});
	const items = history.data?.items ?? [];
	return (
		<section
			aria-label={t.history}
			className="grid gap-2 border-t border-divider pt-3 type-small"
		>
			<h3 className="m-0 type-small font-semibold text-ink">{t.history}</h3>
			{!items.length && (
				<p className="m-0 text-muted">
					{history.isPending
						? t.loading
						: history.isError
							? t.historyFailed
							: t.noHistory}
				</p>
			)}
			{items.length > 0 && (
				<ul className="m-0 grid list-none gap-1.5 p-0">
					{items.map((item) => {
						// A reservation moves only the reserved quantity.
						const delta = ["reserve", "release"].includes(item.kind)
							? item.reserved_delta
							: item.hand_delta;
						const plus = !delta.startsWith("-") && /[1-9]/.test(delta);
						return (
							<li key={item.id} className="flex items-baseline gap-3">
								<span className="min-w-0 flex-1 text-ink">
									{t.kinds[item.kind] ?? item.kind}
								</span>
								<span className="text-muted tabular-nums">
									{new Date(item.created_at).toLocaleString(
										russian ? "ru" : "uz",
										{ dateStyle: "short", timeStyle: "short" },
									)}
								</span>
								<strong className="min-w-16 text-end text-ink tabular-nums">
									{plus && "+"}
									{stockQuantity(delta, row.unit, russian)}
								</strong>
							</li>
						);
					})}
				</ul>
			)}
		</section>
	);
}

/** Records a receipt, an issue or a count of one variant. Mount it to open it. */
export function StockDialog({
	store,
	warehouse,
	row,
	ru: russian,
	refresh,
	onClose,
	finalFocus,
}: {
	store: Store;
	warehouse: string;
	row: StockRow;
	ru: boolean;
	/** Loads the balances again. */
	refresh: () => Promise<unknown>;
	onClose: () => void;
	finalFocus?: ComponentProps<typeof Dialog.Popup>["finalFocus"];
}) {
	const t = russian ? ru : uz;
	const client = useQueryClient();
	const path = `stores/${encodeURIComponent(store.store_id)}/inventory`;
	const [kind, setKind] = useState<Kind>("receipt");
	const [typed, setTyped] = useState("");
	const [fieldError, setFieldError] = useState("");
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	const working = useRef(false);
	// A retry after a lost answer repeats the key, so the change applies once.
	const sent = useRef({ body: "", key: "" });
	const unsure = useRef(false);
	const field = useRef<HTMLInputElement>(null);
	const { name, details } = stockName(row);
	const show = (value: string) => stockQuantity(value, row.unit, russian);
	const onHand = row.on_hand ?? "0";
	const reserved = row.reserved ?? "0";
	const available = row.available ?? "0";
	const micro = (value: string) => toMicro(value) ?? 0n;
	const quantity = parseQuantity(typed);

	function check() {
		if (quantity === undefined) return t.wrong;
		if (kind !== "count" && quantity === "0") return t.zero;
		if (quantity.includes(".") && wholeUnits.includes(row.unit ?? ""))
			return t.whole;
		if (kind === "issue" && micro(quantity) > micro(available))
			return t.tooMany(show(available));
		if (kind === "count" && micro(quantity) < micro(reserved))
			return t.tooFew(show(reserved));
		return "";
	}
	function after() {
		if (quantity === undefined || check()) return undefined;
		if (kind === "count") return quantity;
		const change = micro(quantity);
		return fromMicro(micro(onHand) + (kind === "issue" ? -change : change));
	}
	function explain(e: unknown) {
		if (!(e instanceof ApiError) || e.status === 0 || e.status >= 500)
			return t.lost;
		if (e.code === "REQUEST_IN_PROGRESS") return t.pending;
		if (e.status === 409) return t.changed;
		if (e.status === 403) return t.forbidden;
		if (e.status === 404) return t.gone;
		return t.invalid;
	}
	async function save() {
		if (working.current) return;
		const wrong = check();
		if (wrong) {
			setFieldError(wrong);
			field.current?.focus();
			return;
		}
		const body = JSON.stringify({
			kind,
			warehouse_id: warehouse,
			variant_id: row.variant_id,
			quantity,
		});
		if (sent.current.body !== body)
			sent.current = { body, key: crypto.randomUUID() };
		working.current = true;
		setBusy(true);
		setError("");
		try {
			await request(`${path}/movements`, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"Idempotency-Key": sent.current.key,
				},
				body,
			});
			unsure.current = false;
			await refresh();
			onClose();
		} catch (e) {
			setError(explain(e));
			if (!(e instanceof ApiError) || e.status === 0 || e.status >= 500)
				unsure.current = true;
			else if (e.status === 409) {
				void refresh();
				void client.invalidateQueries({ queryKey: ["movements"] });
			}
		} finally {
			working.current = false;
			setBusy(false);
		}
	}
	function close() {
		if (working.current) return;
		if (unsure.current) void refresh();
		onClose();
	}
	const next = after();
	const tap = "min-h-(--size-tap)";
	return (
		<Dialog.Root
			open
			onOpenChange={(open) => {
				if (!open) close();
			}}
		>
			<Dialog.Portal>
				<Dialog.Backdrop className="fixed inset-0 z-40 bg-scrim" />
				<Dialog.Popup
					className={sheetClass}
					initialFocus={field}
					finalFocus={finalFocus}
				>
					<form
						noValidate
						className="grid min-w-0 gap-4"
						onSubmit={(e) => {
							e.preventDefault();
							void save();
						}}
					>
						<SheetGrip />
						<div className="grid gap-1">
							<Dialog.Title className="m-0 type-heading text-ink">
								{t.title}
							</Dialog.Title>
							<Dialog.Description className="m-0 text-muted">
								{[name, details].filter(Boolean).join(" · ")}
							</Dialog.Description>
						</div>
						<dl className="m-0 grid grid-cols-3 gap-2 rounded-sm bg-panel-sunken p-3">
							{[
								[t.onHand, onHand],
								[t.reserved, reserved],
								[t.available, available],
							].map(([label, value]) => (
								<div key={label} className="grid min-w-0 gap-0.5">
									<dt className="type-caption text-muted">{label}</dt>
									<dd className="m-0 font-semibold text-ink tabular-nums">
										{show(value)}
									</dd>
								</div>
							))}
						</dl>
						<fieldset
							disabled={busy}
							className="m-0 grid min-w-0 gap-4 border-0 p-0"
						>
							<div
								role="radiogroup"
								aria-label={t.kind}
								className="grid grid-cols-3 gap-1 rounded-sm bg-panel-sunken p-1"
							>
								{kinds.map((item) => (
									<label
										key={item}
										className={cn(
											"grid cursor-pointer place-items-center rounded-sm px-2 type-small font-semibold has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-focus",
											tap,
											item === kind
												? "bg-panel-raised text-ink shadow-card"
												: "text-muted",
										)}
									>
										<input
											type="radio"
											name="stock-kind"
											className="sr-only"
											checked={item === kind}
											onChange={() => {
												setKind(item);
												setFieldError("");
												setError("");
											}}
										/>
										{t[item]}
									</label>
								))}
							</div>
							<FormField
								label={t[`${kind}Label`]}
								required
								error={fieldError}
								hint={
									next === undefined ? undefined : `${t.after}: ${show(next)}`
								}
							>
								{(props) => (
									<QuantityInput
										{...props}
										ref={field}
										required
										autoComplete="off"
										placeholder="0"
										affix={unitAfter(row.unit ?? "", russian)}
										className={tap}
										value={typed}
										onChange={(e) => {
											setTyped(e.target.value);
											setFieldError("");
											setError("");
										}}
									/>
								)}
							</FormField>
							{error && (
								<p role="alert" className="m-0 type-small text-danger">
									{error}
								</p>
							)}
							<div className="flex flex-wrap gap-2">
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
								<Button type="submit" className={cn(tap, "flex-[1_1_9rem]")}>
									{busy ? t.saving : t.save}
								</Button>
							</div>
						</fieldset>
						<History
							path={path}
							row={row}
							warehouse={warehouse}
							t={t}
							russian={russian}
						/>
					</form>
				</Dialog.Popup>
			</Dialog.Portal>
		</Dialog.Root>
	);
}
