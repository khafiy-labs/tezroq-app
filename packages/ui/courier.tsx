import { Dialog } from "@base-ui/react/dialog";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "./button";
import { CourierSelfActions, type CourierTask } from "./courier-actions";
import { DeliveryPoint } from "./delivery-point";
import { orderNumber } from "./format";
import type { DeliveryLocation } from "./geo";
import { ApiError, request } from "./session";

type Contact = {
	phone?: string;
	address?: string;
	name?: string;
	courier?: CourierTask;
	version?: number;
	cash_due_minor?: string;
	currency?: string;
	location?: DeliveryLocation;
};
/** The order number for a courier. It opens the destination of the own delivery. */
export function DeliveryLink({
	id,
	number,
	path,
	ru,
}: {
	id: string;
	number?: number | null;
	/** Address of the delivery list of the active store. */
	path: string;
	ru: boolean;
}) {
	const [open, setOpen] = useState(false);
	const client = useQueryClient();
	const moved = useRef(false);
	const url = path + "/" + encodeURIComponent(id) + "/contact";
	const contact = useQuery({
		queryKey: [url],
		enabled: open,
		retry: false,
		gcTime: 0,
		refetchInterval: open ? 15000 : false,
		queryFn: ({ signal }) => request<Contact>(url, { signal }),
	});
	const data = contact.isError ? undefined : contact.data;
	return (
		<Dialog.Root
			open={open}
			onOpenChange={(next) => {
				setOpen(next);
				if (!next && (moved.current || contact.isError)) {
					moved.current = false;
					void client.invalidateQueries({ queryKey: ["delivery"] });
				}
			}}
		>
			<Dialog.Trigger className="min-h-(--size-tap) cursor-pointer font-semibold text-link underline-offset-4 hover:underline">
				{orderNumber(number, id)}
			</Dialog.Trigger>
			<Dialog.Portal>
				<Dialog.Backdrop className="fixed inset-0 z-40 bg-scrim" />
				<Dialog.Popup className="fixed inset-y-0 end-0 z-50 flex w-full max-w-md flex-col gap-5 overflow-y-auto bg-panel p-4 pt-[max(1rem,var(--tg-safe-top,0px))] pb-[max(1rem,env(safe-area-inset-bottom),var(--tg-safe-bottom,0px))] text-ink shadow-pop [overflow-wrap:anywhere] sm:p-6">
					<div className="flex items-center justify-between gap-3">
						<Dialog.Title className="m-0 type-title">
							{ru ? "Доставка" : "Yetkazish"} {orderNumber(number, id)}
						</Dialog.Title>
						<Dialog.Close
							aria-label={ru ? "Закрыть" : "Yopish"}
							render={
								<Button
									variant="secondary"
									className="size-(--size-tap) shrink-0 p-0"
								/>
							}
						>
							<X aria-hidden="true" size={18} />
						</Dialog.Close>
					</div>
					{contact.isError ? (
						<div role="alert" className="grid justify-items-start gap-3">
							{contact.error instanceof ApiError && contact.error.status === 404
								? ru
									? "Эта доставка больше не назначена вам. Обновите список."
									: "Bu yetkazish endi sizga biriktirilmagan. Ro‘yxatni yangilang."
								: ru
									? "Данные не загрузились. Повторите."
									: "Ma’lumot yuklanmadi. Qayta urining."}
							<Button
								variant="secondary"
								onClick={() => void contact.refetch()}
							>
								{ru ? "Повторить" : "Qayta urinish"}
							</Button>
						</div>
					) : !data ? (
						<output>{ru ? "Загрузка…" : "Yuklanmoqda…"}</output>
					) : (
						<>
							{data.phone && (
								<dl className="m-0 grid gap-3">
									<div>
										<dt className="type-small text-muted">
											{ru ? "Получатель" : "Qabul qiluvchi"}
										</dt>
										<dd className="m-0 grid">
											{data.name}
											<a
												className="font-semibold text-link"
												href={"tel:" + data.phone}
											>
												{data.phone}
											</a>
										</dd>
									</div>
									<div>
										<dt className="type-small text-muted">
											{ru ? "Адрес" : "Manzil"}
										</dt>
										<dd className="m-0">{data.address}</dd>
									</div>
								</dl>
							)}
							{data.courier && data.version && (
								<CourierSelfActions
									key={data.version}
									task={data.courier}
									version={data.version}
									path={path + "/" + encodeURIComponent(id)}
									due={data.cash_due_minor}
									currency={data.currency}
									ru={ru}
									done={() => {
										moved.current = true;
										return contact.refetch();
									}}
								/>
							)}
							<DeliveryPoint location={data.location} ru={ru} />
						</>
					)}
				</Dialog.Popup>
			</Dialog.Portal>
		</Dialog.Root>
	);
}
