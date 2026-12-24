import { Dialog } from "@base-ui/react/dialog";
import { useQuery } from "@tanstack/react-query";
import { X } from "lucide-react";
import { useState } from "react";
import { Button } from "./button";
import { DeliveryPoint } from "./delivery-point";
import type { DeliveryLocation } from "./geo";
import { ApiError, request } from "./session";

type Contact = {
	phone: string;
	address: string;
	name: string;
	location?: DeliveryLocation;
};
/** The order number for a courier. It opens the destination of the own delivery. */
export function DeliveryLink({
	id,
	path,
	ru,
}: {
	id: string;
	/** Address of the delivery list of the active store. */
	path: string;
	ru: boolean;
}) {
	const [open, setOpen] = useState(false);
	const url = path + "/" + encodeURIComponent(id) + "/contact";
	const contact = useQuery({
		queryKey: [url],
		enabled: open,
		retry: false,
		gcTime: 0,
		queryFn: ({ signal }) => request<Contact>(url, { signal }),
	});
	const data = contact.isError ? undefined : contact.data;
	return (
		<Dialog.Root open={open} onOpenChange={setOpen}>
			<Dialog.Trigger className="min-h-(--size-tap) cursor-pointer font-semibold text-link underline-offset-4 hover:underline">
				#{id.slice(-8)}
			</Dialog.Trigger>
			<Dialog.Portal>
				<Dialog.Backdrop className="fixed inset-0 z-40 bg-scrim" />
				<Dialog.Popup className="fixed inset-y-0 end-0 z-50 flex w-full max-w-md flex-col gap-5 overflow-y-auto bg-panel p-4 pt-[max(1rem,var(--tg-safe-top,0px))] pb-[max(1rem,env(safe-area-inset-bottom),var(--tg-safe-bottom,0px))] text-ink shadow-pop [overflow-wrap:anywhere] sm:p-6">
					<div className="flex items-center justify-between gap-3">
						<Dialog.Title className="m-0 type-title">
							{ru ? "Доставка" : "Yetkazish"} #{id.slice(-8)}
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
									? "Эта доставка больше не назначена вам."
									: "Bu yetkazish endi sizga biriktirilmagan."
								: ru
									? "Ошибка загрузки"
									: "Yuklashda xato"}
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
							<DeliveryPoint location={data.location} ru={ru} />
						</>
					)}
				</Dialog.Popup>
			</Dialog.Portal>
		</Dialog.Root>
	);
}
