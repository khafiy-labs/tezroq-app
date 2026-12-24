import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "./button";
import { cn } from "./cn";
import { controlClass, FormField, Select, StatusBadge } from "./components";
import { Switch } from "./inputs";
import { useLoading } from "./loader";
import { Card } from "./product-form";
import { ApiError, request, type Store } from "./session";
import { SaveBar } from "./settings";
import { LockedNotice } from "./states";
import { Failure } from "./stores";

/** One method of contracts/openapi/payment.yaml. The account is always masked. */
export type PaymentMethod = {
	method: "cash" | "transfer" | "click";
	version: number;
	enabled: boolean;
	instruction: string;
	details: {
		kind: "card" | "bank";
		holder: string;
		account_mask?: string;
		bank?: string;
		bank_code?: string;
	} | null;
	confirmed_at: string | null;
	test: { merchant_id: string; service_id: string } | null;
	/** Why the method cannot be on. Empty means that it can. */
	issue: string;
};
type PaymentMethods = { methods: PaymentMethod[] };

const names: Record<PaymentMethod["method"], [string, string]> = {
	cash: ["Naqd yoki olishda to‘lash", "Наличные или оплата при получении"],
	transfer: ["Karta yoki bankka o‘tkazma", "Перевод на карту или счёт"],
	click: ["CLICK", "CLICK"],
};
const hints: Record<PaymentMethod["method"], [string, string]> = {
	cash: [
		"Pulni kuryer yoki do‘kon xodimi oladi.",
		"Деньги принимает курьер или сотрудник магазина.",
	],
	transfer: [
		"Pul to‘g‘ridan-to‘g‘ri sizning kartangiz yoki hisobingizga tushadi.",
		"Деньги приходят прямо на вашу карту или счёт.",
	],
	click: [
		"Hali ulanmagan. Faqat sinov raqamlarini saqlash mumkin.",
		"Ещё не подключён. Можно сохранить только тестовые номера.",
	],
};
const refusals: Record<string, [string, string]> = {
	STALE_CONFIG: [
		"Sozlama boshqa joyda o‘zgardi. Sahifani yangilang.",
		"Настройку изменили в другом месте. Обновите страницу.",
	],
	INCOMPLETE_DETAILS: [
		"Avval rekvizitni kiriting",
		"Сначала укажите реквизиты",
	],
	DETAILS_NOT_CONFIRMED: [
		"Rekvizit do‘konga tegishli ekanini tasdiqlang",
		"Подтвердите, что реквизиты принадлежат магазину",
	],
	ACCOUNT_IN_TEXT: [
		"Karta yoki hisob raqamini matnga yozmang. Uning alohida maydoni bor.",
		"Не пишите номер карты или счёта в тексте. Для него есть отдельное поле.",
	],
	SECRET_REQUEST: [
		"Matnda CVV, PIN yoki SMS kod haqida yozib bo‘lmaydi",
		"В тексте нельзя упоминать CVV, PIN или код из SMS",
	],
	STORE_SUSPENDED: ["Do‘kon to‘xtatilgan", "Магазин приостановлен"],
};
const digits = (text: string) => text.replace(/[\s-]/g, "");

/** Mount it with the store ID as the key. */
export function PaymentMethodsPage({
	store,
	ru,
}: {
	store: Store;
	ru: boolean;
}) {
	const editable = store.permissions?.includes("finance.settings") ?? true;
	const path = `stores/${encodeURIComponent(store.store_id)}/payment-methods`;
	const queryKey = ["payment-methods", store.store_id];
	const query = useQuery({
		queryKey,
		queryFn: ({ signal }) => request<PaymentMethods>(path, { signal }),
		enabled: editable,
	});
	useLoading(editable && query.isPending);
	if (!editable)
		return (
			<LockedNotice>
				{ru
					? "Эту страницу открывают владелец и сотрудник финансов."
					: "Bu sahifani do‘kon egasi va moliya xodimi ochadi."}
			</LockedNotice>
		);
	if (query.error)
		return (
			<Failure
				error={query.error}
				lang={ru ? "ru" : "uz-Latn"}
				retry={() => void query.refetch()}
			/>
		);
	if (!query.data) return null;
	return (
		<div className="grid min-w-0 max-w-4xl gap-4">
			<LockedNotice>
				{ru
					? "В приложении покупателя пока работает только оплата наличными. Выбор перевода появится позже. Если выключить наличные, покупатели не смогут оформить заказ."
					: "Xaridor ilovasida hozircha faqat naqd to‘lov ishlaydi. O‘tkazmani tanlash keyinroq qo‘shiladi. Naqdni o‘chirsangiz, xaridorlar buyurtma bera olmaydi."}
			</LockedNotice>
			{query.data.methods.map((saved) => (
				<MethodForm
					// A saved or reloaded method starts a new draft.
					key={saved.method + saved.version}
					saved={saved}
					path={path}
					queryKey={queryKey}
					ru={ru}
				/>
			))}
		</div>
	);
}

function MethodForm({
	saved,
	path,
	queryKey,
	ru,
}: {
	saved: PaymentMethod;
	path: string;
	queryKey: string[];
	ru: boolean;
}) {
	const i = ru ? 1 : 0;
	const { method } = saved;
	const initial = {
		enabled: saved.enabled,
		instruction: saved.instruction,
		kind: saved.details?.kind ?? "card",
		holder: saved.details?.holder ?? "",
		account: "",
		bank: saved.details?.bank ?? "",
		bank_code: saved.details?.bank_code ?? "",
		merchant_id: saved.test?.merchant_id ?? "",
		service_id: saved.test?.service_id ?? "",
		confirmed: false,
	};
	const [draft, setDraft] = useState(initial);
	const [opened, setOpened] = useState(false);
	const body = useId();
	const client = useQueryClient();
	const differs = (...keys: (keyof typeof initial)[]) =>
		keys.some((key) => draft[key] !== initial[key]);
	const newDetails = differs("kind", "holder", "account", "bank", "bank_code");
	const newTest = differs("merchant_id", "service_id");
	const dirty =
		newDetails || newTest || differs("enabled", "instruction", "confirmed");
	// A change that is not saved stays in view.
	const open = opened || dirty;
	const save = useMutation({
		mutationFn: () =>
			request<PaymentMethod>(`${path}/${method}`, {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					expected_version: saved.version,
					enabled: draft.enabled,
					instruction: draft.instruction,
					details: newDetails
						? {
								kind: draft.kind,
								holder: draft.holder,
								// Without a number the server keeps the saved one.
								account: digits(draft.account) || undefined,
								bank: draft.bank,
								bank_code: draft.kind === "bank" ? draft.bank_code : undefined,
							}
						: undefined,
					test: newTest
						? { merchant_id: draft.merchant_id, service_id: draft.service_id }
						: undefined,
					confirmed: draft.confirmed || undefined,
				}),
			}),
		onSuccess: (result) =>
			client.setQueryData<PaymentMethods>(
				queryKey,
				(data) =>
					data && {
						methods: data.methods.map((m) =>
							m.method === result.method ? result : m,
						),
					},
			),
	});
	function set(change: Partial<typeof draft>) {
		setDraft({ ...draft, ...change });
		save.reset();
	}
	const refusal = save.error instanceof ApiError ? save.error : undefined;
	const refused = refusal?.fields[0]?.path;
	const wrong = (field: string) =>
		refused !== field
			? undefined
			: (refusals[refusal?.code ?? ""]?.[i] ??
				(ru ? "Проверьте значение" : "Qiymatni tekshiring"));
	const length = draft.kind === "card" ? 16 : 20;
	const keeps = !!saved.details && saved.details.kind === draft.kind;
	const input = (
		field: "holder" | "account" | "bank" | "bank_code",
		label: string,
		{
			required = true,
			numeric = false,
			hint,
			max = 120,
			placeholder,
		}: {
			required?: boolean;
			numeric?: boolean;
			hint?: string;
			max?: number;
			placeholder?: string;
		} = {},
	) => (
		<FormField
			label={label}
			required={required}
			hint={hint}
			error={wrong("details." + field)}
		>
			{(aria) => (
				<input
					{...aria}
					name={field}
					className={controlClass}
					maxLength={max}
					autoComplete="off"
					inputMode={numeric ? "numeric" : undefined}
					placeholder={placeholder}
					value={draft[field]}
					// A new number or name needs a new confirmation.
					onChange={(e) => set({ [field]: e.target.value, confirmed: false })}
				/>
			)}
		</FormField>
	);
	const askConfirm =
		method === "transfer" && (newDetails || !saved.confirmed_at);
	return (
		<form
			noValidate
			aria-label={names[method][i]}
			onSubmit={(e) => {
				e.preventDefault();
				if (dirty) save.mutate();
			}}
		>
			<fieldset disabled={save.isPending} className="m-0 min-w-0 border-0 p-0">
				<Card
					title={names[method][i]}
					hint={hints[method][i]}
					aside={
						<Switch
							checked={draft.enabled}
							disabled={method === "click"}
							onChange={(e) => set({ enabled: e.target.checked })}
						>
							<span className="sr-only">
								{names[method][i]}: {ru ? "включить" : "yoqish"}
							</span>
						</Switch>
					}
				>
					<div className="flex flex-wrap items-center gap-x-3 gap-y-2">
						<StatusBadge tone={saved.enabled ? "success" : "neutral"}>
							{saved.enabled
								? ru
									? "Включён"
									: "Yoqilgan"
								: method === "click"
									? ru
										? "Не подключён"
										: "Ulanmagan"
									: ru
										? "Выключен"
										: "O‘chirilgan"}
						</StatusBadge>
						{saved.details?.account_mask && (
							<span className="type-small text-muted tabular-nums">
								{[saved.details.account_mask, saved.details.holder]
									.filter(Boolean)
									.join(" · ")}
							</span>
						)}
						<Button
							variant="secondary"
							size="sm"
							className="ms-auto max-md:min-h-(--size-tap)"
							aria-expanded={open}
							aria-controls={body}
							aria-label={`${names[method][i]}: ${ru ? "настроить" : "sozlash"}`}
							disabled={dirty}
							onClick={() => setOpened(!opened)}
						>
							{open
								? ru
									? "Свернуть"
									: "Yopish"
								: ru
									? "Настроить"
									: "Sozlash"}
							<ChevronDown
								aria-hidden="true"
								size={16}
								className={open ? "rotate-180" : undefined}
							/>
						</Button>
					</div>
					{open && (
						<div id={body} className="grid min-w-0 gap-4">
							{method === "transfer" && (
								<div className="grid min-w-0 items-start gap-4 md:grid-cols-2">
									<FormField label={ru ? "Куда" : "Qayerga"}>
										{(aria) => (
											<Select
												{...aria}
												value={draft.kind}
												onChange={(e) =>
													set({
														kind: e.target.value === "bank" ? "bank" : "card",
														account: "",
														confirmed: false,
													})
												}
											>
												<option value="card">{ru ? "Карта" : "Karta"}</option>
												<option value="bank">
													{ru ? "Банковский счёт" : "Bank hisobi"}
												</option>
											</Select>
										)}
									</FormField>
									{input("holder", ru ? "Получатель" : "Qabul qiluvchi")}
									{input(
										"account",
										draft.kind === "card"
											? ru
												? "Номер карты"
												: "Karta raqami"
											: ru
												? "Номер счёта"
												: "Hisob raqami",
										{
											numeric: true,
											max: 30,
											placeholder: keeps
												? saved.details?.account_mask
												: undefined,
											hint: keeps
												? ru
													? "Оставьте пустым, чтобы не менять номер"
													: "Raqam o‘zgarmasa, bo‘sh qoldiring"
												: ru
													? `${length} цифр`
													: `${length} ta raqam`,
										},
									)}
									{input("bank", ru ? "Банк" : "Bank", {
										required: draft.kind === "bank",
									})}
									{draft.kind === "bank" &&
										input("bank_code", ru ? "МФО" : "MFO", {
											numeric: true,
											max: 5,
										})}
								</div>
							)}
							{method === "click" ? (
								<div className="grid min-w-0 items-start gap-4 md:grid-cols-2">
									{(["merchant_id", "service_id"] as const).map((field) => (
										<FormField
											key={field}
											label={
												(field === "merchant_id"
													? "Merchant ID"
													: "Service ID") + (ru ? " (тест)" : " (sinov)")
											}
											error={wrong("test." + field)}
										>
											{(aria) => (
												<input
													{...aria}
													name={field}
													className={controlClass}
													inputMode="numeric"
													maxLength={20}
													autoComplete="off"
													value={draft[field]}
													onChange={(e) => set({ [field]: e.target.value })}
												/>
											)}
										</FormField>
									))}
								</div>
							) : (
								<FormField
									label={
										ru ? "Инструкция для покупателя" : "Xaridorga ko‘rsatma"
									}
									hint={
										ru
											? "Не пишите номер карты и не просите CVV, PIN или код из SMS."
											: "Karta raqamini yozmang, CVV, PIN yoki SMS kodni so‘ramang."
									}
									error={wrong("instruction")}
								>
									{(aria) => (
										<textarea
											{...aria}
											name="instruction"
											rows={3}
											maxLength={500}
											className={cn(controlClass, "resize-y")}
											value={draft.instruction}
											onChange={(e) => set({ instruction: e.target.value })}
										/>
									)}
								</FormField>
							)}
							{askConfirm && (
								<FormField
									inline
									label={
										ru
											? "Реквизиты принадлежат магазину, я проверил(а) номер"
											: "Rekvizit do‘konga tegishli, raqamni tekshirdim"
									}
									error={wrong("confirmed")}
								>
									{(aria) => (
										<input
											{...aria}
											type="checkbox"
											className="size-5 shrink-0 accent-accent"
											checked={draft.confirmed}
											onChange={(e) => set({ confirmed: e.target.checked })}
										/>
									)}
								</FormField>
							)}
							<SaveBar
								ru={ru}
								dirty={dirty}
								valid
								saved={save.isSuccess}
								error={refusals[refusal?.code ?? ""]?.[i] ?? save.error}
								onReset={() => set(initial)}
							/>
						</div>
					)}
				</Card>
			</fieldset>
		</form>
	);
}
