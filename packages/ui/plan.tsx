import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Button } from "./button";
import { cn } from "./cn";
import {
	ConfirmDialog,
	controlClass,
	FormField,
	Select,
	StatusBadge,
	type Tone,
} from "./components";
import { formatMoney } from "./format";
import { useLoading } from "./loader";
import { planAmount, planMetrics, planTime } from "./plan-limit";
import { Card } from "./product-form";
import { ApiError, request, type Store } from "./session";
import { LockedNotice, Notice } from "./states";
import { errors, Failure } from "./stores";

type Text = [uz: string, ru: string];
type Named = { code: string; name_uz: string; name_ru: string };
type Offer = Named & {
	version: number;
	price_minor: number;
	limits: Record<string, number | boolean>;
};
type Usage = {
	metric: string;
	/** Null means that the server does not know the value. */
	used: number | null;
	limit: number | null;
	each: boolean;
	enforced: boolean;
	reset_at: string | null;
	level: 0 | 70 | 90 | 100;
	grace?: { extra: number; started_at: string | null; ends_at: string | null };
};
type ContactKind = "telegram" | "phone" | "email";
type PlanRequest = {
	id: string;
	plan_code: string;
	plan_version: number;
	status: "submitted" | "contacting" | "activated" | "rejected" | "cancelled";
	contact_kind: ContactKind;
	contact: string | null;
	note: string | null;
	version: number;
	created_at: string;
	closed_at: string | null;
};
/** Answer of contracts/openapi/plan.yaml. */
type Overview = {
	plan: Named & {
		price_minor: number;
		ends_at: string | null;
		access_until: string | null;
		expired: boolean;
	};
	usage: Usage[];
	can_request: boolean;
	/** Only for the owner. */
	plans?: Offer[];
	request?: PlanRequest;
	contacts?: { kind: ContactKind; value: string }[];
};

const statuses: Record<PlanRequest["status"], { name: Text; tone: Tone }> = {
	submitted: { name: ["Yuborildi", "Отправлена"], tone: "warning" },
	contacting: { name: ["Bog‘lanilmoqda", "Связываемся"], tone: "info" },
	activated: { name: ["Tarif yoqildi", "Тариф включён"], tone: "success" },
	rejected: { name: ["Rad etildi", "Отклонена"], tone: "danger" },
	cancelled: { name: ["Bekor qilingan", "Отменена"], tone: "neutral" },
};
const kinds: Record<
	ContactKind,
	{ name: Text; type: string; placeholder: string }
> = {
	telegram: {
		name: ["Telegram", "Telegram"],
		type: "text",
		placeholder: "@username",
	},
	phone: {
		name: ["Telefon", "Телефон"],
		type: "tel",
		placeholder: "+998 90 123 45 67",
	},
	email: {
		name: ["Email", "Электронная почта"],
		type: "email",
		placeholder: "nom@example.com",
	},
};
const problems: Record<string, Text> = {
	PLAN_CHANGED: [
		"Tarif shartlari yangilandi. Ularni ko‘rib, arizani qayta yuboring",
		"Условия тарифа обновились. Проверьте их и отправьте заявку ещё раз",
	],
	PLAN_REQUEST_LIMIT: [
		"Bugun juda ko‘p ariza yuborildi. Ertaga urinib ko‘ring",
		"Сегодня отправлено слишком много заявок. Попробуйте завтра",
	],
	PLAN_REQUEST_CHANGED: [
		"Ariza holati o‘zgargan. Yangi holat sahifada",
		"Статус заявки изменился. Новый статус на странице",
	],
	STORE_SUSPENDED: [
		"Do‘kon to‘xtatilgan, ariza yuborib bo‘lmaydi",
		"Магазин остановлен, заявку отправить нельзя",
	],
};
function explain(error: unknown, ru: boolean) {
	const i = ru ? 1 : 0;
	const known =
		error instanceof ApiError
			? (problems[error.code ?? ""] ?? errors[error.status])
			: undefined;
	return (
		known?.[i] ??
		(ru
			? "Не получилось. Повторите попытку"
			: "Bajarilmadi. Qayta urinib ko‘ring")
	);
}
const nameOf = (plan: Named, ru: boolean) => (ru ? plan.name_ru : plan.name_uz);
const priceOf = (minor: number, ru: boolean) =>
	minor === 0
		? ru
			? "Бесплатно"
			: "Bepul"
		: formatMoney(
				{ amount_minor: String(minor), currency: "UZS" },
				ru ? "ru" : "uz",
			) + (ru ? " / месяц" : " / oy");
const pathOf = (store: Store) =>
	`stores/${encodeURIComponent(store.store_id)}/plan`;
const planKey = (store: Store) => ["store-plan", store.store_id];
const historyKey = (store: Store) => ["store-plan-requests", store.store_id];

export function PlanPage({ store, ru }: { store: Store; ru: boolean }) {
	const query = useQuery({
		queryKey: planKey(store),
		queryFn: ({ signal }) => request<Overview>(pathOf(store), { signal }),
	});
	useLoading(query.isPending);
	const [asked, setAsked] = useState("");
	const [sent, setSent] = useState(false);
	const section = useRef<HTMLDivElement>(null);
	if (!query.data)
		return query.error ? (
			<Failure
				error={query.error}
				lang={ru ? "ru" : "uz-Latn"}
				retry={() => void query.refetch()}
			/>
		) : null;
	const { plan, usage, plans = [], can_request, contacts } = query.data;
	const open = query.data.request;
	const offer = plans.find(({ code }) => code === asked);
	return (
		<div className="grid gap-4">
			<CurrentPlan plan={plan} ru={ru} />
			<UsageCard usage={usage} ru={ru} />
			{!can_request && (
				<LockedNotice>
					{ru
						? "Другой тариф запрашивает только владелец магазина."
						: "Boshqa tarifni faqat do‘kon egasi so‘raydi."}
				</LockedNotice>
			)}
			{can_request && (
				<div ref={section} tabIndex={-1} className="grid gap-4 outline-none">
					<output className="sr-only">
						{sent && (ru ? "Заявка отправлена" : "Ariza yuborildi")}
					</output>
					{open && (
						<OpenRequest store={store} item={open} plans={plans} ru={ru} />
					)}
					<Offers
						plans={plans}
						current={plan.code}
						waiting={!!open}
						ru={ru}
						onAsk={(code) => {
							setSent(false);
							setAsked(code);
						}}
					/>
					<History store={store} plans={plans} ru={ru} />
				</div>
			)}
			{offer && !open && (
				<RequestForm
					store={store}
					offer={offer}
					contacts={contacts ?? []}
					ru={ru}
					onSent={() => setSent(true)}
					onClose={() => setAsked("")}
					target={() => section.current}
				/>
			)}
		</div>
	);
}

function CurrentPlan({ plan, ru }: { plan: Overview["plan"]; ru: boolean }) {
	return (
		<Card
			title={ru ? "Текущий тариф" : "Hozirgi tarif"}
			aside={
				plan.expired && (
					<StatusBadge tone="danger">
						{ru ? "Срок истёк" : "Muddati tugagan"}
					</StatusBadge>
				)
			}
		>
			<div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
				<strong className="type-title-lg text-ink">{nameOf(plan, ru)}</strong>
				<span className="text-muted">{priceOf(plan.price_minor, ru)}</span>
			</div>
			{plan.ends_at && (
				<p className="m-0 type-small text-muted">
					{plan.expired && plan.access_until
						? ru
							? `Лимиты тарифа действуют до ${planTime(plan.access_until, true)}. Затем включится Free. Ваши данные сохранятся.`
							: `Tarif limitlari ${planTime(plan.access_until, true)} gacha ishlaydi. Keyin Free yoqiladi. Ma’lumotlaringiz saqlanadi.`
						: ru
							? `Действует до ${planTime(plan.ends_at, true)}.`
							: `${planTime(plan.ends_at, true)} gacha amal qiladi.`}
				</p>
			)}
		</Card>
	);
}

function UsageCard({ usage, ru }: { usage: Usage[]; ru: boolean }) {
	const rows = Object.keys(planMetrics).flatMap(
		(metric) => usage.find((row) => row.metric === metric) ?? [],
	);
	return (
		<Card
			title={ru ? "Использование" : "Ishlatilgan"}
			hint={
				rows.some(({ enforced }) => enforced)
					? undefined
					: ru
						? "Пока лимиты только показаны и ничего не останавливают."
						: "Hozircha limitlar faqat ko‘rsatiladi, hech narsani to‘xtatmaydi."
			}
		>
			<ul className="m-0 grid list-none gap-x-8 gap-y-4 p-0 md:grid-cols-2">
				{rows.map((row) => (
					<UsageRow key={row.metric} row={row} ru={ru} />
				))}
			</ul>
		</Card>
	);
}
function UsageRow({ row, ru }: { row: Usage; ru: boolean }) {
	const { metric, used, limit, level, grace } = row;
	const name = planMetrics[metric][ru ? 1 : 0];
	const amount = (value: number | null) =>
		value === null ? "—" : planAmount(metric, value, ru);
	const absent = limit === 0;
	const text = absent
		? ru
			? "Нет в тарифе"
			: "Tarifda yo‘q"
		: row.each
			? ru
				? `до ${amount(limit)}`
				: `${amount(limit)} tagacha`
			: `${amount(used)} / ${amount(limit)}`;
	const measured = !row.each && !absent && used !== null && !!limit;
	const percent = measured ? Math.min(100, (used / limit) * 100) : 0;
	const full = measured && level === 100;
	const notes = [
		measured &&
			(full
				? ru
					? "Лимит исчерпан"
					: "Limit tugadi"
				: level >= 70 &&
					(ru
						? `Использовано больше ${level}%`
						: `${level}% dan ko‘pi ishlatildi`)),
		grace?.ends_at &&
			(ru
				? `Ещё ${grace.extra} заказов сверх лимита до ${planTime(grace.ends_at, true)}`
				: `Limitdan ortiq yana ${grace.extra} ta buyurtma ${planTime(grace.ends_at, true)} gacha`),
		row.reset_at &&
			!absent &&
			(ru
				? `Обновится ${planTime(row.reset_at)}`
				: `${planTime(row.reset_at)} kuni yangilanadi`),
	].filter(Boolean);
	return (
		<li className="grid content-start gap-1.5">
			<div className="flex items-baseline justify-between gap-3">
				<span className="min-w-0 text-ink">{name}</span>
				<strong
					className={cn(
						"shrink-0 tabular-nums",
						absent && "font-normal text-muted",
					)}
				>
					{text}
				</strong>
			</div>
			{measured && (
				<div
					role="progressbar"
					aria-label={name}
					aria-valuemin={0}
					aria-valuemax={100}
					aria-valuenow={Math.round(percent)}
					aria-valuetext={text}
					className="h-1.5 overflow-hidden rounded-full bg-neutral-soft"
				>
					<div
						className={cn(
							"h-full rounded-full",
							full ? "bg-danger" : level >= 70 ? "bg-warning" : "bg-accent",
						)}
						style={{ width: `${percent}%` }}
					/>
				</div>
			)}
			{notes.length > 0 && (
				<span className="type-small text-muted">{notes.join(" · ")}</span>
			)}
		</li>
	);
}

function Offers({
	plans,
	current,
	waiting,
	ru,
	onAsk,
}: {
	plans: Offer[];
	current: string;
	/** The store has an open request, and it can have only one. */
	waiting: boolean;
	ru: boolean;
	onAsk: (code: string) => void;
}) {
	return (
		<Card
			title={ru ? "Тарифы" : "Tariflar"}
			hint={
				ru
					? "Заявка ничего не списывает и не меняет тариф. Мы свяжемся с вами и договоримся."
					: "Ariza pul yechmaydi va tarifni o‘zgartirmaydi. Siz bilan bog‘lanib, kelishamiz."
			}
		>
			<ul className="m-0 grid list-none gap-3 p-0 lg:grid-cols-3">
				{plans.map((plan) => {
					const own = plan.code === current;
					const name = nameOf(plan, ru);
					const action = own
						? ru
							? "Запросить продление"
							: "Uzaytirishni so‘rash"
						: ru
							? "Отправить заявку"
							: "Ariza yuborish";
					return (
						<li
							key={plan.code}
							className={cn(
								"flex min-w-0 flex-col gap-3 rounded-md border p-4",
								own ? "border-link" : "border-divider",
							)}
						>
							<div className="flex items-start justify-between gap-2">
								<div className="grid min-w-0 gap-0.5">
									<h3 className="m-0 type-heading text-ink">{name}</h3>
									<span className="text-muted">
										{priceOf(plan.price_minor, ru)}
									</span>
								</div>
								{own && (
									<StatusBadge tone="info">
										{ru ? "Ваш тариф" : "Sizniki"}
									</StatusBadge>
								)}
							</div>
							<dl className="m-0 grid gap-1.5 type-small">
								{Object.entries(planMetrics).map(([metric, label]) => {
									const limit = plan.limits[metric];
									return typeof limit === "number" ? (
										<div key={metric} className="flex justify-between gap-3">
											<dt className="min-w-0 text-muted">
												{label[ru ? 1 : 0]}
											</dt>
											<dd className="m-0 shrink-0 tabular-nums">
												{limit
													? planAmount(metric, limit, ru)
													: ru
														? "Нет"
														: "Yo‘q"}
											</dd>
										</div>
									) : null;
								})}
							</dl>
							{plan.code !== "free" && !waiting && (
								<Button
									variant="secondary"
									className="mt-auto min-h-(--size-tap)"
									aria-label={`${action}: ${name}`}
									onClick={() => onAsk(plan.code)}
								>
									{action}
								</Button>
							)}
						</li>
					);
				})}
			</ul>
		</Card>
	);
}

function RequestForm({
	store,
	offer,
	contacts,
	ru,
	onSent,
	onClose,
	target,
}: {
	store: Store;
	offer: Offer;
	contacts: { kind: ContactKind; value: string }[];
	ru: boolean;
	onSent: () => void;
	onClose: () => void;
	/** Takes the focus when the button of the request is gone. */
	target: () => HTMLElement | null;
}) {
	const client = useQueryClient();
	const i = ru ? 1 : 0;
	const [kind, setKind] = useState<ContactKind>(
		contacts[0]?.kind ?? "telegram",
	);
	const [value, setValue] = useState(contacts[0]?.value ?? "");
	const [note, setNote] = useState("");
	const [consent, setConsent] = useState(false);
	const [wrong, setWrong] = useState<"contact" | "consent">();
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	const working = useRef(false);
	const closed = useRef(false);
	const contactField = useRef<HTMLInputElement>(null);
	const consentField = useRef<HTMLInputElement>(null);
	// A retry after a lost answer repeats the key, so the server keeps one request.
	const attempt = useRef({ body: "", key: "" });
	function refuse(field: "contact" | "consent") {
		setWrong(field);
		(field === "contact" ? contactField : consentField).current?.focus();
	}
	async function submit() {
		if (working.current) return;
		setError("");
		setWrong(undefined);
		if (!value.trim()) return refuse("contact");
		if (!consent) return refuse("consent");
		const body = JSON.stringify({
			plan_code: offer.code,
			plan_version: offer.version,
			contact: { kind, value: value.trim() },
			note: note.trim(),
			consent,
		});
		if (attempt.current.body !== body)
			attempt.current = { body, key: crypto.randomUUID() };
		working.current = true;
		setBusy(true);
		try {
			const item = await request<PlanRequest>(`${pathOf(store)}/requests`, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"Idempotency-Key": attempt.current.key,
				},
				body,
			});
			closed.current = true;
			client.setQueryData<Overview>(
				planKey(store),
				(old) => old && { ...old, request: item },
			);
			onSent();
			onClose();
			void client.invalidateQueries({ queryKey: planKey(store) });
		} catch (e) {
			const code = e instanceof ApiError ? e.code : undefined;
			if (code === "PLAN_REQUEST_OPEN") {
				// Another tab sent it. The page then shows that request.
				closed.current = true;
				await client.invalidateQueries({ queryKey: planKey(store) });
				onClose();
				return;
			}
			if (code === "PLAN_CHANGED")
				await client.invalidateQueries({ queryKey: planKey(store) });
			if (e instanceof ApiError && e.field === "contact") refuse("contact");
			else setError(explain(e, ru));
		} finally {
			working.current = false;
			setBusy(false);
		}
	}
	return (
		<ConfirmDialog
			title={
				ru
					? `Заявка на тариф ${offer.name_ru}`
					: `${offer.name_uz} tarifiga ariza`
			}
			text={
				ru
					? `${priceOf(offer.price_minor, ru)}. Это не оплата: мы свяжемся с вами.`
					: `${priceOf(offer.price_minor, ru)}. Bu to‘lov emas: siz bilan bog‘lanamiz.`
			}
			error={error}
			busy={busy}
			cancel={ru ? "Назад" : "Ortga"}
			confirm={ru ? "Отправить заявку" : "Ariza yuborish"}
			onConfirm={() => void submit()}
			onCancel={onClose}
			finalFocus={() => (closed.current ? target() : true)}
		>
			<FormField label={ru ? "Как с вами связаться" : "Bog‘lanish usuli"}>
				{(props) => (
					<Select
						{...props}
						className="mt-1.5"
						value={kind}
						onChange={(e) => {
							const next = e.target.value as ContactKind;
							setKind(next);
							setValue(contacts.find((c) => c.kind === next)?.value ?? "");
							setWrong(undefined);
						}}
					>
						{(Object.keys(kinds) as ContactKind[]).map((key) => (
							<option key={key} value={key}>
								{kinds[key].name[i]}
							</option>
						))}
					</Select>
				)}
			</FormField>
			<FormField
				label={ru ? "Контакт" : "Kontakt"}
				required
				error={
					wrong === "contact"
						? ru
							? `Проверьте контакт, например ${kinds[kind].placeholder}`
							: `Kontaktni tekshiring, masalan ${kinds[kind].placeholder}`
						: undefined
				}
			>
				{(props) => (
					<input
						{...props}
						ref={contactField}
						className={controlClass}
						type={kinds[kind].type}
						maxLength={254}
						placeholder={kinds[kind].placeholder}
						value={value}
						onChange={(e) => {
							setValue(e.target.value);
							setWrong(undefined);
						}}
					/>
				)}
			</FormField>
			<FormField label={ru ? "Комментарий" : "Izoh"}>
				{(props) => (
					<textarea
						{...props}
						className={controlClass}
						rows={2}
						maxLength={1000}
						placeholder={ru ? "Необязательно" : "Ixtiyoriy"}
						value={note}
						onChange={(e) => setNote(e.target.value)}
					/>
				)}
			</FormField>
			<FormField
				inline
				label={
					ru
						? "Разрешаю использовать контакт только для этой заявки"
						: "Kontaktimdan faqat shu ariza uchun foydalanishga roziman"
				}
				error={
					wrong === "consent"
						? ru
							? "Без согласия мы не сможем связаться"
							: "Roziliksiz bog‘lana olmaymiz"
						: undefined
				}
			>
				{(props) => (
					<input
						{...props}
						ref={consentField}
						type="checkbox"
						className="size-4.5 shrink-0 accent-accent"
						checked={consent}
						onChange={(e) => {
							setConsent(e.target.checked);
							setWrong(undefined);
						}}
					/>
				)}
			</FormField>
		</ConfirmDialog>
	);
}

const planName = (plans: Offer[], code: string, ru: boolean) => {
	const plan = plans.find((item) => item.code === code);
	return plan ? nameOf(plan, ru) : code;
};

function OpenRequest({
	store,
	item,
	plans,
	ru,
}: {
	store: Store;
	item: PlanRequest;
	plans: Offer[];
	ru: boolean;
}) {
	const client = useQueryClient();
	const [asking, setAsking] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const status = statuses[item.status];
	async function cancel() {
		if (busy) return;
		setBusy(true);
		setError("");
		try {
			await request(
				`${pathOf(store)}/requests/${encodeURIComponent(item.id)}/cancel`,
				{
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ version: item.version }),
				},
			);
			setAsking(false);
			void client.invalidateQueries({ queryKey: historyKey(store) });
			await client.invalidateQueries({ queryKey: planKey(store) });
		} catch (e) {
			setError(explain(e, ru));
			if (e instanceof ApiError && [404, 409].includes(e.status)) {
				setAsking(false);
				void client.invalidateQueries({ queryKey: historyKey(store) });
				void client.invalidateQueries({ queryKey: planKey(store) });
			}
		} finally {
			setBusy(false);
		}
	}
	return (
		<Card
			title={
				ru
					? `Заявка: ${planName(plans, item.plan_code, ru)}`
					: `Ariza: ${planName(plans, item.plan_code, ru)}`
			}
			hint={planTime(item.created_at, true)}
			aside={
				<StatusBadge tone={status.tone}>{status.name[ru ? 1 : 0]}</StatusBadge>
			}
		>
			<div className="grid gap-1">
				{item.contact && (
					<p className="m-0">
						{kinds[item.contact_kind].name[ru ? 1 : 0]}: {item.contact}
					</p>
				)}
				{item.note && (
					<p className="m-0 whitespace-pre-wrap text-muted">{item.note}</p>
				)}
			</div>
			{error && !asking && <Notice tone="warning" title={error} />}
			<Button
				variant="secondary"
				className="min-h-(--size-tap) justify-self-start"
				onClick={() => {
					setError("");
					setAsking(true);
				}}
			>
				{ru ? "Отменить заявку" : "Arizani bekor qilish"}
			</Button>
			{asking && (
				<ConfirmDialog
					title={ru ? "Отменить заявку?" : "Ariza bekor qilinsinmi?"}
					text={
						ru
							? "Текущий тариф не изменится. Позже можно отправить новую заявку."
							: "Hozirgi tarif o‘zgarmaydi. Keyin yangi ariza yuborishingiz mumkin."
					}
					error={error}
					busy={busy}
					cancel={ru ? "Назад" : "Ortga"}
					confirm={ru ? "Отменить заявку" : "Arizani bekor qilish"}
					tone="danger"
					onConfirm={() => void cancel()}
					onCancel={() => setAsking(false)}
				/>
			)}
		</Card>
	);
}

const shownRequests = 5;
/** The last closed requests, so the owner sees the answer to them. */
function History({
	store,
	plans,
	ru,
}: {
	store: Store;
	plans: Offer[];
	ru: boolean;
}) {
	const { data } = useQuery({
		queryKey: historyKey(store),
		queryFn: ({ signal }) =>
			request<{ requests: PlanRequest[] }>(`${pathOf(store)}/requests`, {
				signal,
			}),
	});
	const closed = (data?.requests ?? [])
		.filter(({ closed_at }) => closed_at)
		.slice(0, shownRequests);
	if (!closed.length) return null;
	return (
		<Card title={ru ? "Прошлые заявки" : "Avvalgi arizalar"}>
			<ul className="m-0 list-none p-0">
				{closed.map((item) => (
					<li
						key={item.id}
						className="flex flex-wrap items-center justify-between gap-2 border-t border-divider py-3 first:border-t-0 first:pt-0"
					>
						<span className="grid">
							<strong>{planName(plans, item.plan_code, ru)}</strong>
							<span className="type-small text-muted">
								{planTime(item.closed_at ?? item.created_at)}
							</span>
						</span>
						<StatusBadge tone={statuses[item.status].tone}>
							{statuses[item.status].name[ru ? 1 : 0]}
						</StatusBadge>
					</li>
				))}
			</ul>
		</Card>
	);
}
