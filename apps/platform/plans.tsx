import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@tezroq/ui/button";
import { cn } from "@tezroq/ui/cn";
import {
	ConfirmDialog,
	controlClass,
	fieldLabel,
	StatusBadge,
} from "@tezroq/ui/components";
import { planAmount, planMetrics, planTime } from "@tezroq/ui/plan-limit";
import { ApiError } from "@tezroq/ui/session";
import { useState } from "react";
import { failure, money, send, useText } from "./data";
import { Card, Failed, Tile, Tiles, Waiting } from "./parts";
import { useOnce } from "./plan-change";
import {
	type Catalog,
	catalogQuery,
	type Plan,
	type PlanVersion,
	planName,
	planStatsQuery,
} from "./plan-data";
import { amountText, readAmount } from "./store-plan";

export function PlansPage() {
	const { t } = useText();
	const query = useQuery(catalogQuery);
	return (
		<div className="grid gap-4">
			<div>
				<h1 className="m-0 type-title-lg">{t("Tariflar", "Тарифы")}</h1>
				<p className="m-0 mt-1 type-small text-muted">
					{t(
						"Nashr qilingan versiya o‘zgarmaydi. O‘zgartirish uchun qoralama yarating, tekshiring va nashr qiling.",
						"Опубликованная версия не меняется. Для изменений создайте черновик, проверьте и опубликуйте его.",
					)}
				</p>
			</div>
			{query.data ? (
				<>
					<RolloutCard plans={query.data.plans} />
					{query.data.plans.map((plan) => (
						<PlanCard
							key={plan.code}
							plan={plan}
							metrics={query.data.metrics}
						/>
					))}
				</>
			) : query.error ? (
				<Failed error={query.error} retry={() => void query.refetch()} />
			) : (
				<Waiting />
			)}
		</div>
	);
}

const modes = {
	off: ["o‘chiq", "выключен"],
	shadow: ["kuzatuv", "наблюдение"],
	enforce: ["yoqilgan", "включён"],
} as const;

/** Counts of the rollout. The nominal amount is no revenue. */
function RolloutCard({ plans }: { plans: Plan[] }) {
	const { ru, t } = useText();
	const { data, error, refetch } = useQuery(planStatsQuery);
	if (error) return <Failed error={error} retry={() => void refetch()} />;
	if (!data?.plans) return null;
	const paid = data.plans.filter((p) => p.code !== "free");
	const total = (key: "granted" | "trials" | "nominal_minor") =>
		paid.reduce((sum, p) => sum + p[key], 0);
	return (
		<Card title={t("Tariflar holati", "Состояние тарифов")}>
			<Tiles>
				<Tile
					label={t("Berilgan tariflar", "Выданные тарифы")}
					value={total("granted")}
					note={`${t("sinov", "пробные")}: ${total("trials")}`}
				/>
				<Tile
					label={t("Nominal narxi, oyiga", "Номинал за месяц")}
					value={money(String(total("nominal_minor")), "UZS", ru)}
					note={t(
						"Bu tushum emas: to‘lov qayd etilmaydi",
						"Это не выручка: оплаты не учитываются",
					)}
				/>
				<Tile
					label={t("Ochiq arizalar", "Открытые заявки")}
					value={data.open_requests}
				/>
				<Tile
					label={t("Yordam, 30 kun", "Поддержка, 30 дней")}
					value={`${data.support_minutes} ${t("daq", "мин")}`}
				/>
			</Tiles>
			{data.drift > 0 && (
				<p role="alert" className="mt-3 mb-0 type-small text-danger">
					{t("Hisobda nomuvofiqlik bor", "Есть расхождения в учёте")}:{" "}
					{data.drift}
				</p>
			)}
			<div className="mt-4 grid gap-x-8 gap-y-4 md:grid-cols-2">
				<div>
					<h3 className="m-0 mb-2 type-body-strong">
						{t("Do‘konlar", "Магазины")}
					</h3>
					<ul className="m-0 grid list-none gap-1.5 p-0 type-small">
						{data.plans.map((p) => (
							<li key={p.code} className="flex justify-between gap-3">
								<span className="text-muted">
									{planName(plans, p.code, ru)}
								</span>
								<span className="tabular-nums">{p.stores}</span>
							</li>
						))}
					</ul>
				</div>
				<div>
					<h3 className="m-0 mb-2 type-body-strong">
						{t("Limitdan oshgan, shu oy", "Сверх лимита, этот месяц")}
					</h3>
					<ul className="m-0 grid list-none gap-1.5 p-0 type-small">
						{data.limits.map((l) => (
							<li key={l.metric} className="flex justify-between gap-3">
								<span className="min-w-0 text-muted">
									{planMetrics[l.metric]?.[ru ? 1 : 0] ?? l.metric} ·{" "}
									{modes[l.mode][ru ? 1 : 0]}
								</span>
								<span className="tabular-nums">{l.refused}</span>
							</li>
						))}
					</ul>
				</div>
			</div>
		</Card>
	);
}

/** A failed save because of another operator loads the new draft. */
function useCatalogChange() {
	const client = useQueryClient();
	return {
		onSuccess: (data: Catalog) =>
			client.setQueryData(catalogQuery.queryKey, data),
		onError: (error: Error) => {
			if (error instanceof ApiError && error.status === 409)
				void client.invalidateQueries({ queryKey: catalogQuery.queryKey });
		},
	};
}

function PlanCard({
	plan,
	metrics,
}: {
	plan: Plan;
	metrics: Catalog["metrics"];
}) {
	const { ru, t } = useText();
	const [editing, setEditing] = useState(false);
	const [publishing, setPublishing] = useState(false);
	const draft = plan.versions.find((v) => !v.published_at);
	const [active, ...old] = plan.versions.filter((v) => v.published_at);
	const base = draft ?? active;
	const names = Object.keys(planMetrics);
	const limits = metrics
		.filter((m) => m.kind === "limit")
		.sort((a, b) => names.indexOf(a.code) - names.indexOf(b.code));
	return (
		<Card title={ru ? plan.name_ru : plan.name_uz}>
			{active && (
				<>
					<p className="mt-0 mb-3 flex flex-wrap items-center gap-2">
						<StatusBadge tone="success">
							v{active.version} · {t("amalda", "действует")}
						</StatusBadge>
						<strong>
							{money(String(active.price_minor), active.currency, ru)}
							{t(" / oy", " / месяц")}
						</strong>
						<span className="type-small text-muted">
							{t("Do‘konlar", "Магазины")}: {active.stores}
						</span>
					</p>
					<dl className="m-0 grid gap-x-8 gap-y-2 md:grid-cols-2">
						{limits.map(({ code }) => (
							<div key={code} className="flex justify-between gap-3">
								<dt className="min-w-0 text-muted">
									{planMetrics[code]?.[ru ? 1 : 0] ?? code}
								</dt>
								<dd className="m-0 text-end tabular-nums">
									{planAmount(code, Number(active.limits[code] ?? 0), ru)}
								</dd>
							</div>
						))}
					</dl>
				</>
			)}
			<div className="mt-4 border-t border-divider pt-3">
				{draft && (
					<p className="mt-0 mb-3 flex flex-wrap items-center gap-2">
						<StatusBadge tone="warning">
							v{draft.version} · {t("qoralama", "черновик")}
						</StatusBadge>
						<span className="type-small text-muted">
							{planTime(draft.created_at, true)} · {draft.created_by}
						</span>
					</p>
				)}
				{editing && base ? (
					<DraftForm
						key={draft?.revision ?? "new"}
						plan={plan}
						base={base}
						limits={limits}
						onClose={() => setEditing(false)}
					/>
				) : (
					<div className="flex flex-wrap gap-2">
						<Button variant="secondary" onClick={() => setEditing(true)}>
							{draft
								? t("Qoralamani tahrirlash", "Изменить черновик")
								: t("Yangi qoralama", "Новый черновик")}
						</Button>
						{draft && (
							<Button onClick={() => setPublishing(true)}>
								{t("Ko‘rib chiqish va nashr", "Проверить и опубликовать")}
							</Button>
						)}
					</div>
				)}
			</div>
			{!!old.length && (
				<details className="mt-4 border-t border-divider pt-3">
					<summary className="min-h-(--size-tap) cursor-pointer type-body-strong">
						{t("Eski versiyalar", "Прошлые версии")}
					</summary>
					<ul className="m-0 list-none p-0">
						{old.map((v) => (
							<li key={v.version} className="py-1.5 type-small tabular-nums">
								v{v.version} · {money(String(v.price_minor), v.currency, ru)} ·{" "}
								{planTime(v.published_at ?? v.created_at)}
								{v.published_by && ` · ${v.published_by}`} ·{" "}
								{t("do‘konlar", "магазины")}: {v.stores}
							</li>
						))}
					</ul>
				</details>
			)}
			{publishing && draft && (
				<PublishDialog
					plan={plan}
					draft={draft}
					active={active}
					limits={limits}
					onClose={() => setPublishing(false)}
				/>
			)}
		</Card>
	);
}

function DraftForm({
	plan,
	base,
	limits,
	onClose,
}: {
	plan: Plan;
	base: PlanVersion;
	limits: Catalog["metrics"];
	onClose: () => void;
}) {
	const { ru, t } = useText();
	const [price, setPrice] = useState(String(base.price_minor / 100));
	const [texts, setTexts] = useState<Record<string, string>>(() =>
		Object.fromEntries(
			limits.map(({ code }) => [
				code,
				amountText(code, Number(base.limits[code] ?? 0)),
			]),
		),
	);
	const change = useCatalogChange();
	const save = useMutation({
		mutationFn: (body: unknown) =>
			send<Catalog>(`plans/${plan.code}/draft`, "PUT", body),
		...change,
		onSuccess: (data: Catalog) => {
			change.onSuccess(data);
			onClose();
		},
	});
	const once = useOnce();
	const sum = readAmount("price", price);
	const wrongPrice = sum === undefined || sum > 100_000_000;
	const amounts = limits.map(({ code, ceiling }) => {
		const amount = readAmount(code, texts[code] ?? "");
		return {
			code,
			ceiling: ceiling ?? 0,
			amount,
			wrong: amount === undefined || amount > (ceiling ?? 0),
		};
	});
	const wrong = wrongPrice || amounts.some((a) => a.wrong);
	return (
		<form
			noValidate
			className="grid gap-3"
			onSubmit={(e) => {
				e.preventDefault();
				if (wrong) return;
				const body = {
					revision: base.revision,
					price_minor: sum * 100,
					limits: {
						...base.limits,
						...Object.fromEntries(amounts.map((a) => [a.code, a.amount])),
					},
				};
				once((done) => save.mutate(body, done));
			}}
		>
			<div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
				<label className={fieldLabel}>
					{t("Oylik narx, so‘m", "Цена за месяц, сум")}
					<input
						inputMode="numeric"
						value={price}
						disabled={plan.code === "free"}
						aria-invalid={wrongPrice}
						onChange={(e) => setPrice(e.target.value)}
						className={controlClass}
					/>
				</label>
				{amounts.map(({ code, ceiling, wrong }) => (
					<label key={code} className={fieldLabel}>
						{planMetrics[code]?.[ru ? 1 : 0] ?? code}
						{code === "storage_bytes" && ", MB"}
						<input
							inputMode="numeric"
							value={texts[code] ?? ""}
							aria-invalid={wrong}
							onChange={(e) => setTexts({ ...texts, [code]: e.target.value })}
							className={controlClass}
						/>
						<span
							className={cn(
								"mt-1 type-caption",
								wrong ? "text-danger" : "text-muted",
							)}
						>
							{t("Ko‘pi bilan", "Не больше")}: {planAmount(code, ceiling, ru)}
						</span>
					</label>
				))}
			</div>
			{save.error && (
				<p role="alert" className="m-0 type-small text-danger">
					{failure(save.error, t)}
				</p>
			)}
			<div className="flex flex-wrap gap-2">
				<Button type="submit" disabled={wrong || save.isPending}>
					{t("Qoralamani saqlash", "Сохранить черновик")}
				</Button>
				<Button variant="secondary" disabled={save.isPending} onClick={onClose}>
					{t("Bekor qilish", "Отмена")}
				</Button>
			</div>
		</form>
	);
}

/** Shows each difference from the version in use before the publication. */
function PublishDialog({
	plan,
	draft,
	active,
	limits,
	onClose,
}: {
	plan: Plan;
	draft: PlanVersion;
	active: PlanVersion | undefined;
	limits: Catalog["metrics"];
	onClose: () => void;
}) {
	const { ru, t } = useText();
	const change = useCatalogChange();
	// The operator confirms the draft on the screen, not a newer one.
	const [seen, setSeen] = useState(draft);
	const publish = useMutation({
		mutationFn: () =>
			send<Catalog>(`plans/${plan.code}/draft/publish`, "POST", {
				revision: seen.revision,
				confirm: true,
			}),
		...change,
		onSuccess: (data: Catalog) => {
			change.onSuccess(data);
			onClose();
		},
	});
	const once = useOnce();
	const outdated = seen.revision !== draft.revision;
	const price = (v?: PlanVersion) =>
		v ? money(String(v.price_minor), v.currency, ru) : "—";
	const amount = (code: string, v?: PlanVersion) =>
		v ? planAmount(code, Number(v.limits[code] ?? 0), ru) : "—";
	const rows = [
		{
			name: t("Oylik narx", "Цена за месяц"),
			before: price(active),
			after: price(seen),
		},
		...limits.map(({ code }) => ({
			name: planMetrics[code]?.[ru ? 1 : 0] ?? code,
			before: amount(code, active),
			after: amount(code, seen),
		})),
	].filter(({ before, after }) => before !== after);
	return (
		<ConfirmDialog
			title={`${ru ? plan.name_ru : plan.name_uz} v${seen.version}: ${t("nashr qilinsinmi?", "опубликовать?")}`}
			text={t(
				"Nashrni qaytarib bo‘lmaydi. Do‘konlar hozirgi versiyasida qoladi, yangi tarif berilganda shu versiya ishlaydi.",
				"Публикацию нельзя отменить. Магазины останутся на своей версии, а новые выдачи будут использовать эту.",
			)}
			cancel={t("Bekor qilish", "Отмена")}
			confirm={
				outdated
					? t("Yangi qoralamani ko‘rish", "Показать новый черновик")
					: t("Nashr qilish", "Опубликовать")
			}
			confirmDisabled={!outdated && !rows.length}
			busy={publish.isPending}
			error={publish.error ? failure(publish.error, t) : undefined}
			onCancel={onClose}
			onConfirm={() => {
				if (outdated) {
					setSeen(draft);
					publish.reset();
				} else once((done) => publish.mutate(undefined, done));
			}}
		>
			{rows.length ? (
				<ul className="m-0 grid list-none gap-1.5 p-0 type-small">
					{rows.map(({ name, before, after }) => (
						<li key={name} className="flex justify-between gap-3">
							<span className="min-w-0 text-muted">{name}</span>
							<span className="text-end tabular-nums">
								{before} → <strong>{after}</strong>
							</span>
						</li>
					))}
				</ul>
			) : (
				<p className="m-0 type-small text-muted">
					{t(
						"Qoralama amaldagi versiyadan farq qilmaydi",
						"Черновик не отличается от действующей версии",
					)}
				</p>
			)}
		</ConfirmDialog>
	);
}
