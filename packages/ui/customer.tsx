import { Dialog } from "@base-ui/react/dialog";
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { Button } from "./button";
import { StatusBadge } from "./components";
import { formatMoney } from "./format";
import { OrderChat } from "./order-chat";
import { ApiError, request } from "./session";

type Customer = {
	display_name: string;
	contacts?: string[];
	phones?: { phone: string; verified: boolean }[];
	addresses?: { address: string; zone: string }[];
	/** Null for a customer without a Telegram account. */
	telegram?: { username: string } | null;
	/** The buyer keeps checkout data in this store. */
	saved?: boolean;
	marketing?: boolean;
};
export type CustomerOrder = {
	id: string;
	order_number?: number;
	status: string;
	currency: string;
	amount_minor: string;
	created_at?: string;
};
type Orders = { items: CustomerOrder[]; next_cursor: string | null };

const refused = (error: unknown, ru: boolean) =>
	error instanceof ApiError && error.status === 403
		? ru
			? "Нет доступа. Обратитесь к владельцу магазина."
			: "Ruxsat yo‘q. Do‘kon egasidan so‘rang."
		: error instanceof ApiError && error.status === 404
			? ru
				? "Клиент не найден. Обновите список."
				: "Mijoz topilmadi. Ro‘yxatni yangilang."
			: ru
				? "Данные не загрузились. Повторите."
				: "Ma’lumot yuklanmadi. Qayta urining.";

function Block({ title, children }: { title: string; children: ReactNode }) {
	return (
		<section className="grid gap-1.5">
			<h3 className="m-0 type-small font-normal text-muted">{title}</h3>
			{children}
		</section>
	);
}

/** The customer name. It opens the profile and the orders of this store beside the page. */
export function CustomerLink({
	id,
	name,
	path,
	ru,
	orders,
	owner,
	renderOrder,
}: {
	id: string;
	name: string;
	/** Address of the customer list of the active store. */
	path: string;
	ru: boolean;
	/** The user can read orders. */
	orders: boolean;
	/** Only the owner can delete the saved data. */
	owner: boolean;
	renderOrder: (order: CustomerOrder) => ReactNode;
}) {
	const [open, setOpen] = useState(false);
	return (
		<Dialog.Root open={open} onOpenChange={setOpen}>
			<Dialog.Trigger className="min-h-(--size-tap) max-w-full cursor-pointer text-start font-semibold [overflow-wrap:anywhere] text-link underline-offset-4 hover:underline">
				{name}
			</Dialog.Trigger>
			<Dialog.Portal>
				<Dialog.Backdrop className="fixed inset-0 z-40 bg-scrim" />
				<Dialog.Popup className="fixed inset-y-0 end-0 z-50 flex w-full max-w-md flex-col gap-5 overflow-y-auto bg-panel p-6 text-ink shadow-pop">
					<div className="flex items-start justify-between gap-3">
						<Dialog.Title className="min-w-0 type-title [overflow-wrap:anywhere]">
							{name}
						</Dialog.Title>
						<Dialog.Close render={<Button variant="secondary" size="sm" />}>
							{ru ? "Закрыть" : "Yopish"}
						</Dialog.Close>
					</div>
					<Card
						path={path + "/" + encodeURIComponent(id)}
						stores={path.replace(/\/customers$/, "")}
						ru={ru}
						orders={orders}
						owner={owner}
						renderOrder={renderOrder}
					/>
				</Dialog.Popup>
			</Dialog.Portal>
		</Dialog.Root>
	);
}

function Card({
	path,
	stores,
	ru,
	orders,
	owner,
	renderOrder,
}: {
	path: string;
	/** Address of the active store. */
	stores: string;
	ru: boolean;
	orders: boolean;
	owner: boolean;
	renderOrder: (order: CustomerOrder) => ReactNode;
}) {
	const detail = useQuery({
		queryKey: [path],
		retry: false,
		gcTime: 0,
		queryFn: ({ signal }) => request<Customer>(path, { signal }),
	});
	const history = useInfiniteQuery({
		queryKey: [path, "orders"],
		enabled: orders,
		retry: false,
		gcTime: 0,
		initialPageParam: "",
		queryFn: ({ signal, pageParam }) =>
			request<Orders>(
				path + "/orders" + (pageParam ? "?cursor=" + pageParam : ""),
				{ signal },
			),
		getNextPageParam: (page) => page.next_cursor || undefined,
	});
	if (detail.isPending) return <p>{ru ? "Загрузка…" : "Yuklanmoqda…"}</p>;
	if (detail.isError)
		return (
			<div role="alert" className="grid justify-items-start gap-3">
				{refused(detail.error, ru)}
				<Button variant="secondary" onClick={() => void detail.refetch()}>
					{ru ? "Повторить" : "Qayta urinish"}
				</Button>
			</div>
		);
	const { phones = [], addresses = [], contacts = [], telegram } = detail.data;
	const list = history.data?.pages
		.flatMap((page) => page.items)
		.sort((a, b) => (b.created_at ?? "").localeCompare(a.created_at ?? ""));
	const [newest] = list ?? [];
	const other = contacts.filter((c) => !phones.some((p) => p.phone === c));
	return (
		<>
			<Block title={ru ? "Телефон" : "Telefon"}>
				{phones.map(({ phone, verified }) => (
					<div key={phone} className="flex flex-wrap items-center gap-2">
						<a className="font-semibold text-link" href={"tel:" + phone}>
							{phone}
						</a>
						<StatusBadge tone={verified ? "success" : "neutral"}>
							{verified
								? ru
									? "Подтверждён Telegram"
									: "Telegram tasdiqlagan"
								: ru
									? "Указан вручную"
									: "Qo‘lda yozilgan"}
						</StatusBadge>
					</div>
				))}
				{other.map((contact) => (
					<div key={contact} className="[overflow-wrap:anywhere]">
						{contact}
					</div>
				))}
				{!phones.length && !other.length && (
					<p className="m-0 type-small">
						{ru
							? "Клиент не сохранил телефон. Контакт указан в заказе."
							: "Mijoz telefonni saqlamagan. Kontakt buyurtma ichida."}
					</p>
				)}
			</Block>
			<Block title="Telegram">
				{telegram ? (
					<div className="flex flex-wrap items-center gap-2">
						<StatusBadge tone="success">
							{ru ? "Привязан" : "Ulangan"}
						</StatusBadge>
						{telegram.username ? (
							<a
								className="font-semibold text-link"
								href={"https://t.me/" + telegram.username}
								target="_blank"
								rel="noreferrer"
							>
								@{telegram.username}
							</a>
						) : (
							<span className="type-small text-muted">
								{ru
									? "Имени пользователя (@) нет"
									: "Foydalanuvchi nomi (@) yo‘q"}
							</span>
						)}
					</div>
				) : (
					<span>{ru ? "Не привязан" : "Ulanmagan"}</span>
				)}
				{telegram && newest && (
					<OrderChat
						path={stores + "/orders/" + encodeURIComponent(newest.id) + "/chat"}
						number={newest.order_number}
						ru={ru}
					/>
				)}
			</Block>
			<Block title={ru ? "Адреса" : "Manzillar"}>
				{addresses.map(({ address, zone }) => (
					<div key={zone + address} className="[overflow-wrap:anywhere]">
						{[zone, address].filter(Boolean).join(", ")}
					</div>
				))}
				{!addresses.length && (
					<p className="m-0 type-small">
						{ru ? "Нет сохранённых адресов" : "Saqlangan manzil yo‘q"}
					</p>
				)}
			</Block>
			{orders && (
				<Block title={ru ? "Заказы" : "Buyurtmalar"}>
					{history.isPending && <p>{ru ? "Загрузка…" : "Yuklanmoqda…"}</p>}
					{history.isError && (
						<p role="alert" className="m-0">
							{refused(history.error, ru)}
						</p>
					)}
					{list?.map((order) => (
						<div
							key={order.id}
							className="grid gap-1 border-b border-divider py-2 last:border-b-0"
						>
							<div className="flex flex-wrap items-center justify-between gap-2">
								{renderOrder(order)}
							</div>
							<div className="flex justify-between gap-2 type-small text-muted">
								<span>
									{order.created_at &&
										new Date(order.created_at).toLocaleString(ru ? "ru" : "uz")}
								</span>
								<span className="tabular-nums">
									{order.currency === "UZS"
										? formatMoney(
												{ amount_minor: order.amount_minor, currency: "UZS" },
												ru ? "ru" : "uz",
											)
										: order.amount_minor + " " + order.currency}
								</span>
							</div>
						</div>
					))}
					{list?.length === 0 && (
						<p className="m-0 type-small">
							{ru ? "Заказов нет" : "Buyurtma yo‘q"}
						</p>
					)}
					{history.hasNextPage && (
						<Button
							variant="secondary"
							disabled={history.isFetchingNextPage}
							onClick={() => void history.fetchNextPage()}
						>
							{ru ? "Показать ещё" : "Yana ko‘rsatish"}
						</Button>
					)}
				</Block>
			)}
			{owner && detail.data.saved && (
				<Erase path={path} ru={ru} done={() => detail.refetch()} />
			)}
		</>
	);
}

/** Deletes the saved checkout data when the buyer asks the store for it. */
function Erase({
	path,
	ru,
	done,
}: {
	path: string;
	ru: boolean;
	done: () => Promise<unknown>;
}) {
	const [asking, setAsking] = useState(false);
	const erase = useMutation({
		mutationFn: () => request(path + "/profile", { method: "DELETE" }),
		onSuccess: done,
	});
	if (!asking)
		return (
			<Button variant="secondary" onClick={() => setAsking(true)}>
				{ru ? "Удалить сохранённые данные" : "Saqlangan ma’lumotni o‘chirish"}
			</Button>
		);
	return (
		<div className="grid gap-3">
			<p className="m-0 type-small">
				{ru
					? "Удалятся имя, телефон, адреса и получатели. Контакты в заказах останутся."
					: "Ism, telefon, manzil va qabul qiluvchilar o‘chadi. Buyurtmalardagi kontakt qoladi."}
			</p>
			{erase.isError && (
				<p role="alert" className="m-0 text-danger">
					{ru
						? "Не удалось удалить. Повторите."
						: "O‘chirilmadi. Qayta urining."}
				</p>
			)}
			<div className="flex flex-wrap gap-2">
				<Button
					variant="danger"
					disabled={erase.isPending}
					onClick={() => erase.mutate()}
				>
					{ru ? "Удалить" : "O‘chirish"}
				</Button>
				<Button
					variant="secondary"
					disabled={erase.isPending}
					onClick={() => setAsking(false)}
				>
					{ru ? "Назад" : "Orqaga"}
				</Button>
			</div>
		</div>
	);
}
