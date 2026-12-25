import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Button } from "@tezroq/ui/button";
import { ConfirmDialog, controlClass, fieldLabel } from "@tezroq/ui/components";
import { request } from "@tezroq/ui/session";
import { Notice } from "@tezroq/ui/states";
import { useState } from "react";
import { BotCard } from "./bot";
import { SalesChart } from "./chart";
import {
	date,
	dateTime,
	failure,
	money,
	type StoreDetail,
	send,
	useText,
} from "./data";
import { Card, Failed, State, Tile, Tiles, Waiting } from "./parts";
import { meQuery } from "./plan-data";
import { StorePlanCard } from "./store-plan";

function useChange(id: string) {
	const client = useQueryClient();
	return useMutation({
		mutationFn: ({
			action,
			method,
			body,
		}: {
			action: string;
			method?: string;
			body?: unknown;
		}) => send<StoreDetail>(`stores/${id}/${action}`, method, body),
		onSuccess: (data) => {
			client.setQueryData(["platform-store", id], data);
			void client.invalidateQueries({ queryKey: ["platform-stores"] });
			void client.invalidateQueries({ queryKey: ["platform-overview"] });
		},
	});
}

export function StorePage({ id }: { id: string }) {
	const { ru, t } = useText();
	const query = useQuery({
		queryKey: ["platform-store", id],
		queryFn: ({ signal }) =>
			request<StoreDetail>("platform/stores/" + encodeURIComponent(id), {
				signal,
			}),
	});
	const enter = useMutation({
		mutationFn: () => send<{ admin_path: string }>(`stores/${id}/access`),
		onSuccess: (data) => location.assign(data.admin_path),
	});
	const me = useQuery(meQuery);
	const s = query.data;
	const back = (
		<Link to="/stores" className="type-small font-semibold text-link">
			← {t("Do‘konlar", "Магазины")}
		</Link>
	);
	if (!s)
		return (
			<>
				{back}
				{query.error ? (
					<Failed error={query.error} retry={() => void query.refetch()} />
				) : (
					<Waiting />
				)}
			</>
		);
	const limit = (value: number | null) =>
		value === null ? t("limitsiz", "без лимита") : value;
	return (
		<div className="grid gap-4">
			<div>{back}</div>
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div className="min-w-0">
					<h1 className="m-0 mb-1 type-title-lg text-ink">{s.name}</h1>
					<State suspended={!!s.suspended_at} />
				</div>
				<div className="grid justify-items-start gap-1 sm:justify-items-end">
					<Button disabled={enter.isPending} onClick={() => enter.mutate()}>
						{t("Adminkaga kirish", "Войти в админку")}
					</Button>
					<span className="type-caption text-muted">
						{t(
							"1 soat, to‘liq huquq. Auditda qoladi",
							"1 час, полный доступ. Пишется в аудит",
						)}
					</span>
					{enter.error && (
						<span role="alert" className="type-small text-danger">
							{failure(enter.error, t)}
						</span>
					)}
				</div>
			</div>
			{s.suspended_reason && s.suspended_at && (
				<Notice
					tone="danger"
					title={`${t("To‘xtatilgan", "Приостановлен")}: ${date(s.suspended_at)}`}
				>
					<span>{s.suspended_reason}</span>
				</Notice>
			)}
			<Tiles>
				<Tile
					label={t("Savdo, 30 kun", "Продажи, 30 дней")}
					value={money(s.sales_minor, s.currency, ru)}
				/>
				<Tile
					label={t("Buyurtmalar, 30 kun", "Заказы, 30 дней")}
					value={s.orders}
				/>
				<Tile
					label={t("Oxirgi buyurtma", "Последний заказ")}
					value={date(s.last_order_at)}
				/>
				<Tile
					label={t("Mahsulotlar", "Товары")}
					value={s.products}
					note={`${t("Yaratilgan", "Создано")}: ${s.created_products} / ${limit(s.product_limit)}`}
				/>
			</Tiles>
			<Card title={`${t("Kunlik savdo", "Продажи по дням")}, ${s.currency}`}>
				<SalesChart
					days={s.days}
					until={s.until}
					count={30}
					currency={s.currency}
				/>
			</Card>
			{me.data?.manages_plans && <StorePlanCard id={id} />}
			<div className="grid items-start gap-4 lg:grid-cols-2">
				<Card title={t("Ma’lumot", "Сведения")}>
					<dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2">
						<dt className="text-muted">{t("Egasi", "Владелец")}</dt>
						<dd className="m-0">
							{s.owners.length
								? s.owners.map((o) => (
										<span key={o.email + o.name} className="block">
											{[o.name, o.email].filter(Boolean).join(" · ")}
										</span>
									))
								: "—"}
						</dd>
						<dt className="text-muted">{t("Manzil", "Адрес")}</dt>
						<dd className="m-0">{s.slug}</dd>
						<dt className="text-muted">{t("Ochilgan", "Создан")}</dt>
						<dd className="m-0">{date(s.created_at)}</dd>
					</dl>
				</Card>
				<Limits
					key={`${s.product_limit} ${s.monthly_product_limit}`}
					store={s}
				/>
				<BotCard id={id} />
				<Suspension store={s} />
				<Card title={t("Kirishlar tarixi", "История входов")}>
					{s.accesses.length ? (
						<ul className="m-0 grid list-none p-0">
							{s.accesses.map((a) => (
								<li
									key={a.opened_at + a.email}
									className="border-t border-divider py-2.5 first:border-t-0 first:pt-0"
								>
									<span className="block tabular-nums">
										{dateTime(a.opened_at)} – {dateTime(a.ended_at)}
									</span>
									<span className="type-small text-muted">{a.email}</span>
								</li>
							))}
						</ul>
					) : (
						<p className="m-0 text-muted">
							{t("Hech kim kirmagan", "Никто не входил")}
						</p>
					)}
				</Card>
			</div>
		</div>
	);
}

/** An empty input means no limit. Wrong text gives undefined. */
function readLimit(text: string) {
	const digits = text.replace(/\s/g, "");
	if (!digits) return null;
	const value = /^\d{1,7}$/.test(digits) ? Number(digits) : Number.NaN;
	return value <= 1_000_000 ? value : undefined;
}

function Limits({ store }: { store: StoreDetail }) {
	const { t } = useText();
	const change = useChange(store.store_id);
	const [total, setTotal] = useState(String(store.product_limit ?? ""));
	const [monthly, setMonthly] = useState(
		String(store.monthly_product_limit ?? ""),
	);
	const product_limit = readLimit(total);
	const monthly_product_limit = readLimit(monthly);
	const wrong =
		product_limit === undefined || monthly_product_limit === undefined;
	const same =
		product_limit === store.product_limit &&
		monthly_product_limit === store.monthly_product_limit;
	const unlimited = t("Limitsiz", "Без лимита");
	return (
		<Card title={t("Mahsulot limiti", "Лимит товаров")}>
			<form
				noValidate
				className="grid gap-3"
				onSubmit={(e) => {
					e.preventDefault();
					if (!wrong && !same)
						change.mutate({
							action: "limits",
							method: "PATCH",
							body: { product_limit, monthly_product_limit },
						});
				}}
			>
				<div className="grid gap-3 sm:grid-cols-2">
					<label className={fieldLabel}>
						{t("Jami", "Всего")}
						<input
							inputMode="numeric"
							value={total}
							placeholder={unlimited}
							aria-invalid={product_limit === undefined}
							onChange={(e) => setTotal(e.target.value)}
							className={controlClass}
						/>
						<span className="mt-1 type-caption text-muted">
							{t("Yaratilgan", "Создано")}: {store.created_products}
						</span>
					</label>
					<label className={fieldLabel}>
						{t("Bir oyda", "В месяц")}
						<input
							inputMode="numeric"
							value={monthly}
							placeholder={unlimited}
							aria-invalid={monthly_product_limit === undefined}
							onChange={(e) => setMonthly(e.target.value)}
							className={controlClass}
						/>
						<span className="mt-1 type-caption text-muted">
							{t("Bu oyda", "В этом месяце")}: {store.created_products_month}
						</span>
					</label>
				</div>
				<p className="m-0 type-small text-muted">
					{t(
						"Limit yaratilgan barcha mahsulotlarni sanaydi. O‘chirilgan mahsulot joy bo‘shatmaydi. Bo‘sh maydon limitsiz degani.",
						"Лимит считает все созданные товары. Удалённый товар не освобождает место. Пустое поле означает «без лимита».",
					)}
				</p>
				{wrong && (
					<p role="alert" className="m-0 type-small text-danger">
						{t(
							"0 dan 1 000 000 gacha butun son kiriting",
							"Введите целое число от 0 до 1 000 000",
						)}
					</p>
				)}
				{change.error && (
					<p role="alert" className="m-0 type-small text-danger">
						{failure(change.error, t)}
					</p>
				)}
				<Button
					type="submit"
					variant="secondary"
					className="justify-self-start"
					disabled={wrong || same || change.isPending}
				>
					{t("Saqlash", "Сохранить")}
				</Button>
			</form>
		</Card>
	);
}

function Suspension({ store }: { store: StoreDetail }) {
	const { t } = useText();
	const change = useChange(store.store_id);
	const [open, setOpen] = useState(false);
	const [reason, setReason] = useState("");
	const suspended = !!store.suspended_at;
	const close = () => {
		setOpen(false);
		setReason("");
		change.reset();
	};
	return (
		<Card title={t("Do‘konni to‘xtatish", "Приостановка магазина")}>
			<p className="mt-0 mb-3 text-muted">
				{t(
					"To‘xtatilgan do‘kon buyurtma olmaydi va hech narsani o‘zgartira olmaydi. Ma’lumotlari saqlanadi.",
					"Приостановленный магазин не принимает заказы и ничего не меняет. Данные сохраняются.",
				)}
			</p>
			<Button
				variant={suspended ? "secondary" : "danger-soft"}
				onClick={() => setOpen(true)}
			>
				{suspended
					? t("Qayta ochish", "Возобновить")
					: t("To‘xtatish", "Приостановить")}
			</Button>
			{open && (
				<ConfirmDialog
					title={
						suspended
							? t("Do‘kon qayta ochilsinmi?", "Возобновить магазин?")
							: t("Do‘kon to‘xtatilsinmi?", "Приостановить магазин?")
					}
					text={store.name}
					tone={suspended ? "primary" : "danger"}
					cancel={t("Bekor qilish", "Отмена")}
					confirm={
						suspended
							? t("Qayta ochish", "Возобновить")
							: t("To‘xtatish", "Приостановить")
					}
					confirmDisabled={!suspended && !reason.trim()}
					busy={change.isPending}
					error={change.error ? failure(change.error, t) : undefined}
					onCancel={close}
					onConfirm={() =>
						change.mutate(
							suspended
								? { action: "resume" }
								: { action: "suspend", body: { reason: reason.trim() } },
							{ onSuccess: close },
						)
					}
				>
					{!suspended && (
						<label className={fieldLabel}>
							{t(
								"Sabab (do‘kon xodimlari ko‘radi)",
								"Причина (её увидят сотрудники магазина)",
							)}
							<textarea
								rows={3}
								maxLength={500}
								value={reason}
								onChange={(e) => setReason(e.target.value)}
								className={controlClass}
							/>
						</label>
					)}
				</ConfirmDialog>
			)}
		</Card>
	);
}
