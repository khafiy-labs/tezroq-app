import { useQuery } from "@tanstack/react-query";
import { Button } from "@tezroq/ui/button";
import { cn } from "@tezroq/ui/cn";
import {
	controlClass,
	FormField,
	fieldLabel,
	Select,
	StatusBadge,
} from "@tezroq/ui/components";
import { planAmount, planMetrics, planTime } from "@tezroq/ui/plan-limit";
import { type ReactNode, useState } from "react";
import { useText } from "./data";
import { Card, Failed, Waiting } from "./parts";
import { DayField, exceeded, PlanChange, ReasonField } from "./plan-change";
import {
	catalogQuery,
	dayEnd,
	dayStart,
	type Grant,
	type Override,
	type Plan,
	type PlanRequest,
	planDay,
	planName,
	type StorePlan,
	storePlanQuery,
} from "./plan-data";

type Dialog =
	| { kind: "grant" | "override" }
	| { kind: "move" | "stop"; grant: Grant }
	| { kind: "end"; override: Override };

export function StorePlanCard({ id }: { id: string }) {
	const { ru, t } = useText();
	const query = useQuery(storePlanQuery(id));
	const plans = useQuery(catalogQuery).data?.plans;
	const [dialog, setDialog] = useState<Dialog>();
	const title = t("Tarif", "Тариф");
	const data = query.data;
	if (!data)
		return (
			<Card title={title}>
				{query.error ? (
					<Failed error={query.error} retry={() => void query.refetch()} />
				) : (
					<Waiting />
				)}
			</Card>
		);
	const { plan } = data;
	const moment = Date.now();
	const over = new Set(exceeded(data).map(({ metric }) => metric));
	const close = () => setDialog(undefined);
	return (
		<Card title={title}>
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div className="min-w-0">
					<p className="m-0 flex flex-wrap items-center gap-2 type-body-strong">
						{planName(plans, plan?.code ?? null, ru)}
						{plan && ` v${plan.version}`}
						{plan?.trial && <StatusBadge>{t("Sinov", "Пробный")}</StatusBadge>}
					</p>
					<p className="m-0 mt-1 type-small text-muted">
						{plan?.ends_at
							? `${t("Tugaydi", "Заканчивается")}: ${planTime(plan.ends_at, true)}`
							: t("Muddatsiz", "Бессрочно")}
						{plan?.access_until &&
							plan.access_until !== plan.ends_at &&
							t(
								`. Imkoniyatlar ${planTime(plan.access_until, true)} gacha`,
								`. Возможности до ${planTime(plan.access_until, true)}`,
							)}
					</p>
				</div>
				<div className="flex flex-wrap gap-2">
					<Button onClick={() => setDialog({ kind: "grant" })}>
						{t("Tarif berish", "Выдать тариф")}
					</Button>
					<Button
						variant="secondary"
						onClick={() => setDialog({ kind: "override" })}
					>
						{t("Limitni o‘zgartirish", "Изменить лимит")}
					</Button>
				</div>
			</div>
			<dl className="m-0 mt-4 grid gap-x-8 gap-y-2 md:grid-cols-2">
				{data.usage.map(({ metric, used, limit }) => (
					<div key={metric} className="flex justify-between gap-3">
						<dt className="min-w-0 text-muted">
							{planMetrics[metric]?.[ru ? 1 : 0] ?? metric}
						</dt>
						<dd
							className={cn(
								"m-0 text-end tabular-nums",
								over.has(metric) && "font-semibold text-danger",
							)}
						>
							{used !== null && `${planAmount(metric, used, ru)} / `}
							{limit === null ? "—" : planAmount(metric, limit, ru)}
							{over.has(metric) && ` · ${t("limitdan ko‘p", "выше лимита")}`}
						</dd>
					</div>
				))}
			</dl>
			<History title={t("Berilgan tariflar", "Выданные тарифы")}>
				{data.grants.map((g) => {
					const ended =
						g.ends_at !== null &&
						(g.ends_at === g.starts_at ||
							new Date(g.access_until ?? g.ends_at).getTime() <= moment);
					return (
						<Row
							key={g.id}
							title={`${planName(plans, g.plan_code, ru)} v${g.plan_version}${g.trial ? ` · ${t("sinov", "пробный")}` : ""}`}
							period={`${planTime(g.starts_at, true)} – ${g.ends_at ? planTime(g.ends_at, true) : t("muddatsiz", "бессрочно")}`}
							item={g}
						>
							{g.plan_code !== "free" && !ended && (
								<>
									<Button
										variant="secondary"
										onClick={() => setDialog({ kind: "move", grant: g })}
									>
										{t("Muddatni o‘zgartirish", "Изменить срок")}
									</Button>
									<Button
										variant="danger-soft"
										onClick={() => setDialog({ kind: "stop", grant: g })}
									>
										{t("Hozir tugatish", "Завершить сейчас")}
									</Button>
								</>
							)}
						</Row>
					);
				})}
			</History>
			{!!data.overrides.length && (
				<History title={t("Alohida limitlar", "Отдельные лимиты")}>
					{data.overrides.map((o) => (
						<Row
							key={o.id}
							title={`${planMetrics[o.metric]?.[ru ? 1 : 0] ?? o.metric}: ${planAmount(o.metric, o.amount, ru)}`}
							period={`${planTime(o.starts_at, true)} – ${planTime(o.ends_at, true)}`}
							item={o}
						>
							{new Date(o.ends_at).getTime() > moment && (
								<Button
									variant="danger-soft"
									onClick={() => setDialog({ kind: "end", override: o })}
								>
									{t("Hozir tugatish", "Завершить сейчас")}
								</Button>
							)}
						</Row>
					))}
				</History>
			)}
			<Audit items={data.audit} />
			{dialog?.kind === "grant" && (
				<GrantDialog id={id} data={data} plans={plans} onClose={close} />
			)}
			{dialog?.kind === "override" && (
				<OverrideDialog id={id} data={data} plans={plans} onClose={close} />
			)}
			{(dialog?.kind === "move" || dialog?.kind === "stop") && (
				<EndDialog
					id={id}
					path={`grants/${dialog.grant.id}/end`}
					item={data.grants.find((g) => g.id === dialog.grant.id)}
					move={dialog.kind === "move"}
					title={
						dialog.kind === "move"
							? t("Tarif muddati", "Срок тарифа")
							: t("Tarif hozir tugatilsinmi?", "Завершить тариф сейчас?")
					}
					plans={plans}
					onClose={close}
				/>
			)}
			{dialog?.kind === "end" && (
				<EndDialog
					id={id}
					path={`overrides/${dialog.override.id}/end`}
					item={data.overrides.find((o) => o.id === dialog.override.id)}
					title={t("Alohida limit tugatilsinmi?", "Завершить отдельный лимит?")}
					plans={plans}
					onClose={close}
				/>
			)}
		</Card>
	);
}

function History({ title, children }: { title: string; children: ReactNode }) {
	return (
		<section className="mt-4 border-t border-divider pt-3">
			<h3 className="m-0 mb-1 type-body-strong">{title}</h3>
			<ul className="m-0 list-none p-0">{children}</ul>
		</section>
	);
}
function Row({
	title,
	period,
	item,
	children,
}: {
	title: string;
	period: string;
	item: Pick<Grant, "reason" | "change_reason" | "actor">;
	children: ReactNode;
}) {
	return (
		<li className="grid gap-1 border-t border-divider py-2.5 first:border-t-0">
			<strong>{title}</strong>
			<span className="type-small tabular-nums">{period}</span>
			<span className="type-small text-muted">
				{[item.reason, item.change_reason, item.actor]
					.filter(Boolean)
					.join(" · ")}
			</span>
			<span className="mt-1 flex flex-wrap gap-2 empty:hidden">{children}</span>
		</li>
	);
}

const resources: Record<string, [string, string]> = {
	store_plan_grants: ["Tarif", "Тариф"],
	plan_overrides: ["Alohida limit", "Отдельный лимит"],
	plan_requests: ["Ariza", "Заявка"],
	plan_usage_events: ["Hisob tuzatildi", "Исправление учёта"],
};
const fields: Record<string, [string, string]> = {
	plan_code: ["tarif", "тариф"],
	plan_version: ["versiya", "версия"],
	starts_at: ["boshlanish", "начало"],
	ends_at: ["tugash", "конец"],
	expiry_grace: ["72 soat", "72 часа"],
	trial: ["sinov", "пробный"],
	source: ["manba", "источник"],
	reason: ["sabab", "причина"],
	change_reason: ["o‘zgarish sababi", "причина изменения"],
	metric: ["limit", "лимит"],
	amount: ["qiymat", "значение"],
	status: ["holat", "статус"],
	period: ["oy", "месяц"],
	kind: ["tur", "вид"],
	delta: ["farq", "разница"],
};
function Audit({ items }: { items: StorePlan["audit"] }) {
	const { ru, t } = useText();
	const i = ru ? 1 : 0;
	const show = (field: string, value: unknown) =>
		value === null || value === undefined
			? "—"
			: field.endsWith("_at")
				? planTime(String(value), true)
				: String(value);
	if (!items.length) return null;
	return (
		<details className="mt-4 border-t border-divider pt-3">
			<summary className="min-h-(--size-tap) cursor-pointer type-body-strong">
				{t("Audit", "Аудит")}
			</summary>
			<ul className="m-0 list-none p-0">
				{items.map((a) => (
					<li
						key={a.id}
						className="border-t border-divider py-2.5 type-small first:border-t-0"
					>
						<span className="block tabular-nums">
							{planTime(a.created_at, true)} ·{" "}
							{resources[a.resource]?.[i] ?? a.resource}
							{a.actor && ` · ${a.actor}`}
						</span>
						<span className="text-muted">
							{Object.entries(a.diff)
								.map(
									([field, { before, after }]) =>
										`${fields[field]?.[i] ?? field}: ${before === null || before === undefined ? "" : `${show(field, before)} → `}${show(field, after)}`,
								)
								.join(", ")}
						</span>
					</li>
				))}
			</ul>
		</details>
	);
}

/** Gives a plan for a period. With a request, the grant closes the request too. */
export function GrantDialog({
	id,
	data,
	plans,
	request,
	onClose,
}: {
	id: string;
	data: StorePlan;
	plans: Plan[] | undefined;
	request?: PlanRequest;
	onClose: () => void;
}) {
	const { ru, t } = useText();
	const offers = (plans ?? [])
		.filter(({ code }) =>
			request ? code === request.plan_code : code !== "free",
		)
		.flatMap((plan) =>
			plan.versions
				.filter((v) => v.published_at)
				.map((v) => ({
					code: plan.code,
					version: v.version,
					id: `${plan.code}/${v.version}`,
				})),
		);
	const [chosen, setChosen] = useState(
		request ? `${request.plan_code}/${request.plan_version}` : "",
	);
	const offer = offers.find((o) => o.id === chosen) ?? offers[0];
	const [starts, setStarts] = useState("");
	const [ends, setEnds] = useState(() => planDay(30));
	const [trial, setTrial] = useState(false);
	const [reason, setReason] = useState("");
	const active = data.grants.find(
		(g) => g.id === data.plan?.grant_id && g.plan_code !== "free",
	);
	const [replace, setReplace] = useState(true);
	return (
		<PlanChange
			id={id}
			path="grants"
			title={t("Tarif berish", "Выдать тариф")}
			text={t(
				"Bu operator qarori. Tizim to‘lov olmaydi va daromad yozmaydi.",
				"Это решение оператора. Система не принимает оплату и не записывает доход.",
			)}
			confirm={t("Tarif berish", "Выдать тариф")}
			plans={plans}
			onClose={onClose}
			body={
				offer && reason.trim() && ends
					? {
							plan_code: offer.code,
							plan_version: offer.version,
							...(starts && { starts_at: dayStart(starts) }),
							ends_at: dayEnd(ends),
							trial,
							reason: reason.trim(),
							...(request && {
								request: { id: request.id, version: request.version },
							}),
							...(active &&
								replace && {
									replaces: { id: active.id, version: active.version },
								}),
						}
					: undefined
			}
		>
			<FormField label={t("Tarif", "Тариф")}>
				{(props) => (
					<Select
						{...props}
						value={offer?.id ?? ""}
						onChange={(e) => setChosen(e.target.value)}
					>
						{offers.map((o) => (
							<option key={o.id} value={o.id}>
								{`${planName(plans, o.code, ru)} v${o.version}`}
							</option>
						))}
					</Select>
				)}
			</FormField>
			<div className="grid gap-3 min-[400px]:grid-cols-2">
				<DayField
					label={t("Boshlanish (bo‘sh — hozir)", "Начало (пусто — сейчас)")}
					value={starts}
					min={planDay(1)}
					onChange={setStarts}
				/>
				<DayField
					label={t("Oxirgi kun", "Последний день")}
					value={ends}
					min={starts || planDay()}
					onChange={setEnds}
				/>
			</div>
			{active && (
				<label className="flex min-h-(--size-tap) items-center gap-2 type-small">
					<input
						type="checkbox"
						checked={replace}
						onChange={(e) => setReplace(e.target.checked)}
					/>
					{t(
						`Hozirgi tarif o‘rniga (${planName(plans, active.plan_code, ru)}). Yangisi boshlanganda eskisi tugaydi`,
						`Вместо текущего тарифа (${planName(plans, active.plan_code, ru)}). Он закончится с началом нового`,
					)}
				</label>
			)}
			<label className="flex min-h-(--size-tap) items-center gap-2 type-small">
				<input
					type="checkbox"
					checked={trial}
					onChange={(e) => setTrial(e.target.checked)}
				/>
				{t("Sinov muddati (bepul)", "Пробный период (бесплатно)")}
			</label>
			<ReasonField value={reason} onChange={setReason} />
		</PlanChange>
	);
}

function EndDialog({
	id,
	path,
	item,
	move = false,
	title,
	plans,
	onClose,
}: {
	id: string;
	path: string;
	item: Pick<Grant, "version" | "ends_at"> | undefined;
	/** Asks for a new last day. Without it, the record stops now. */
	move?: boolean;
	title: string;
	plans: Plan[] | undefined;
	onClose: () => void;
}) {
	const { t } = useText();
	const [ends, setEnds] = useState("");
	const [reason, setReason] = useState("");
	return (
		<PlanChange
			id={id}
			path={path}
			title={title}
			text={
				move
					? t(
							"Kechroq kun muddatni uzaytiradi. Ertaroq kun tarifni shu kuni tugatadi, qo‘shimcha 72 soat berilmaydi.",
							"Более поздний день продлевает тариф. Более ранний завершает его в этот день, без дополнительных 72 часов.",
						)
					: undefined
			}
			tone={move ? "primary" : "danger"}
			confirm={
				move
					? t("Saqlash", "Сохранить")
					: t("Hozir tugatish", "Завершить сейчас")
			}
			plans={plans}
			onClose={onClose}
			body={
				item && reason.trim() && (!move || ends)
					? {
							version: item.version,
							reason: reason.trim(),
							...(move ? { ends_at: dayEnd(ends) } : { now: true }),
						}
					: undefined
			}
		>
			{move && (
				<DayField
					label={t("Oxirgi kun", "Последний день")}
					value={ends}
					min={planDay()}
					onChange={setEnds}
				/>
			)}
			<ReasonField value={reason} onChange={setReason} />
		</PlanChange>
	);
}

function OverrideDialog({
	id,
	data,
	plans,
	onClose,
}: {
	id: string;
	data: StorePlan;
	plans: Plan[] | undefined;
	onClose: () => void;
}) {
	const { ru, t } = useText();
	const [metric, setMetric] = useState("orders");
	const [text, setText] = useState("");
	const [ends, setEnds] = useState(() => planDay(30));
	const [reason, setReason] = useState("");
	const ceiling = data.usage.find((u) => u.metric === metric)?.ceiling ?? 0;
	const amount = readAmount(metric, text);
	const wrong = text !== "" && (amount === undefined || amount > ceiling);
	return (
		<PlanChange
			id={id}
			path="overrides"
			title={t("Limitni o‘zgartirish", "Изменить лимит")}
			text={t(
				"Shu do‘kon uchun bitta limit vaqtincha almashadi. Tarif o‘zgarmaydi.",
				"Один лимит этого магазина временно меняется. Тариф остаётся прежним.",
			)}
			confirm={t("Saqlash", "Сохранить")}
			plans={plans}
			onClose={onClose}
			body={
				amount !== undefined && !wrong && reason.trim() && ends
					? { metric, amount, ends_at: dayEnd(ends), reason: reason.trim() }
					: undefined
			}
		>
			<FormField label={t("Limit", "Лимит")}>
				{(props) => (
					<Select
						{...props}
						value={metric}
						onChange={(e) => setMetric(e.target.value)}
					>
						{data.usage.map((u) => (
							<option key={u.metric} value={u.metric}>
								{planMetrics[u.metric]?.[ru ? 1 : 0] ?? u.metric}
							</option>
						))}
					</Select>
				)}
			</FormField>
			<label className={fieldLabel}>
				{t("Yangi qiymat", "Новое значение")}
				{metric === "storage_bytes" && ", MB"}
				<input
					inputMode="numeric"
					value={text}
					aria-invalid={wrong}
					onChange={(e) => setText(e.target.value)}
					className={controlClass}
				/>
				<span className="mt-1 type-caption text-muted">
					{t("Ko‘pi bilan", "Не больше")}: {planAmount(metric, ceiling, ru)}
				</span>
			</label>
			<DayField
				label={t("Oxirgi kun", "Последний день")}
				value={ends}
				min={planDay()}
				onChange={setEnds}
			/>
			<ReasonField value={reason} onChange={setReason} />
		</PlanChange>
	);
}

const megabyte = 1024 * 1024;
/** Reads a limit. A person enters the storage in megabytes. */
export function readAmount(metric: string, text: string) {
	const digits = text.replace(/\s/g, "");
	if (!/^\d{1,9}$/.test(digits)) return undefined;
	return Number(digits) * (metric === "storage_bytes" ? megabyte : 1);
}
export const amountText = (metric: string, amount: number) =>
	String(metric === "storage_bytes" ? amount / megabyte : amount);
