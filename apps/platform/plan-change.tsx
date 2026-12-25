import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ConfirmDialog, controlClass, fieldLabel } from "@tezroq/ui/components";
import { planAmount, planMetrics, planTime } from "@tezroq/ui/plan-limit";
import { ApiError } from "@tezroq/ui/session";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { failure, send, useText } from "./data";
import { type Plan, planName, type StorePlan } from "./plan-data";

/** The limits that the usage of the store exceeds. */
export const exceeded = (plan: StorePlan) =>
	plan.usage.filter(
		({ used, limit }) => used !== null && limit !== null && used > limit,
	);

export function useStorePlanSaved(id: string) {
	const client = useQueryClient();
	return (data?: StorePlan) => {
		if (data) client.setQueryData(["platform-store-plan", id], data);
		else
			void client.invalidateQueries({ queryKey: ["platform-store-plan", id] });
		for (const key of [
			"platform-plan-requests",
			"platform-plan-request",
			"platform-plans",
		])
			void client.invalidateQueries({ queryKey: [key] });
	};
}

/** Ignores a second click before the button becomes disabled. */
export function useOnce() {
	const busy = useRef(false);
	return (run: (done: { onSettled: () => void }) => void) => {
		if (busy.current) return;
		busy.current = true;
		run({
			onSettled: () => {
				busy.current = false;
			},
		});
	};
}

/**
 * Shows the result of a plan change before the change. The confirmation sends
 * the same body as the preview, and a changed field needs a new preview.
 */
export function PlanChange({
	id,
	path,
	title,
	text,
	confirm,
	body,
	plans,
	tone,
	children,
	onClose,
}: {
	id: string;
	/** Path after the plan of the store. */
	path: string;
	title: string;
	text?: string;
	confirm: string;
	/** Undefined while the form has a wrong value. */
	body: Record<string, unknown> | undefined;
	plans: Plan[] | undefined;
	tone?: "primary" | "danger";
	children: ReactNode;
	onClose: () => void;
}) {
	const { t } = useText();
	const saved = useStorePlanSaved(id);
	const content = JSON.stringify(body);
	const attempt = useRef({ content: "", key: "" });
	const [seen, setSeen] = useState<{ content: string; plan: StorePlan }>();
	const ready = seen !== undefined && seen.content === content;
	// The confirmation takes the place of the preview button. The pause stops a
	// double click on the preview from a confirmation of an unread result.
	const [read, setRead] = useState<unknown>();
	useEffect(() => {
		const timer = setTimeout(() => setRead(seen), 700);
		return () => clearTimeout(timer);
	}, [seen]);
	const once = useOnce();
	const change = useMutation({
		mutationFn: async (kind: "preview" | "confirm") => {
			if (attempt.current.content !== content)
				attempt.current = { content, key: crypto.randomUUID() };
			const plan = await send<StorePlan>(
				`stores/${id}/plan/${path}`,
				"POST",
				{ ...body, [kind]: true },
				attempt.current.key,
			);
			return { kind, content, plan };
		},
		onSuccess: (done) => {
			if (done.kind === "preview") return setSeen(done);
			saved(done.plan);
			onClose();
		},
		onError: (error) => {
			if (error instanceof ApiError && error.status === 409) {
				setSeen(undefined);
				saved();
			}
		},
	});
	return (
		<ConfirmDialog
			title={title}
			text={text}
			tone={ready ? tone : "primary"}
			cancel={t("Bekor qilish", "Отмена")}
			confirm={ready ? confirm : t("Natijani ko‘rish", "Показать результат")}
			confirmDisabled={!body || (ready && read !== seen)}
			busy={change.isPending}
			error={change.error ? failure(change.error, t) : undefined}
			onCancel={onClose}
			onConfirm={() =>
				once((done) => change.mutate(ready ? "confirm" : "preview", done))
			}
		>
			{children}
			{ready && <Preview plan={seen.plan} plans={plans} />}
		</ConfirmDialog>
	);
}

function Preview({
	plan,
	plans,
}: {
	plan: StorePlan;
	plans: Plan[] | undefined;
}) {
	const { ru, t } = useText();
	const over = exceeded(plan);
	const current = plan.plan;
	return (
		<section
			aria-label={t("Natija", "Результат")}
			className="grid gap-2 rounded-md border border-divider bg-panel-sunken p-3 type-small"
		>
			<p className="m-0">
				<strong>
					{planName(plans, current?.code ?? null, ru)}
					{current && ` v${current.version}`}
				</strong>{" "}
				<span className="text-muted">
					({t("holat", "на")} {planTime(plan.at, true)})
				</span>
			</p>
			{current?.ends_at && (
				<p className="m-0 tabular-nums">
					{planTime(current.starts_at ?? plan.at, true)} –{" "}
					{planTime(current.ends_at, true)}
				</p>
			)}
			{over.length ? (
				<div className="text-danger">
					<p className="m-0">
						{t(
							"Ma’lumot limitdan ko‘p. Hech narsa o‘chmaydi, lekin yangisini qo‘shib bo‘lmaydi:",
							"Данных больше лимита. Ничего не удалится, но добавить новое нельзя:",
						)}
					</p>
					<ul className="m-0 mt-1 ps-5">
						{over.map(({ metric, used, limit }) => (
							<li key={metric}>
								{planMetrics[metric]?.[ru ? 1 : 0] ?? metric}:{" "}
								{planAmount(metric, used ?? 0, ru)} /{" "}
								{planAmount(metric, limit ?? 0, ru)}
							</li>
						))}
					</ul>
				</div>
			) : (
				<p className="m-0 text-muted">
					{t("Ma’lumotlar limitga sig‘adi", "Данные укладываются в лимиты")}
				</p>
			)}
		</section>
	);
}

/** Each change has a reason. The audit log keeps it. */
export function ReasonField({
	value,
	onChange,
}: {
	value: string;
	onChange: (value: string) => void;
}) {
	const { t } = useText();
	return (
		<label className={fieldLabel}>
			{t("Sabab (auditda qoladi)", "Причина (сохранится в аудите)")}
			<textarea
				rows={2}
				maxLength={500}
				value={value}
				onChange={(e) => onChange(e.target.value)}
				className={controlClass}
			/>
		</label>
	);
}
export function DayField({
	label,
	value,
	min,
	onChange,
}: {
	label: string;
	value: string;
	min: string;
	onChange: (value: string) => void;
}) {
	return (
		<label className={fieldLabel}>
			{label}
			<input
				type="date"
				value={value}
				min={min}
				onChange={(e) => onChange(e.target.value)}
				className={controlClass}
			/>
		</label>
	);
}
