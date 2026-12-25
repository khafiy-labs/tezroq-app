import { Check, Link2, Navigation } from "lucide-react";
import { useRef, useState } from "react";
import { Button, buttonVariants } from "./button";
import { cn } from "./cn";
import { controlClass, StatusBadge } from "./components";
import {
	confirmedPin,
	type DeliveryLocation,
	googleRoute,
	type Pin,
	useMap,
	yandexRoute,
} from "./geo";
import { MapPicker, PinPreview } from "./map-picker";
import { ApiError, request } from "./session";

/** The coordinates of a confirmed point, or undefined. */
export function pinOf(location?: DeliveryLocation | null): Pin | undefined {
	if (!location || location.status === "unconfirmed") return undefined;
	const { lat, lng, source = "manual", accuracy } = location;
	return typeof lat !== "number" ||
		typeof lng !== "number" ||
		!Number.isFinite(lat) ||
		!Number.isFinite(lng) ||
		Math.abs(lat) > 90 ||
		Math.abs(lng) > 180
		? undefined
		: { lat, lng, source, accuracy };
}
/** The point of a delivery for the staff and the assigned courier. */
export function DeliveryPoint({
	location,
	ru,
}: {
	/** Null for a pickup. Undefined without the permission. */
	location?: DeliveryLocation | null;
	ru: boolean;
}) {
	const [copied, setCopied] = useState("");
	const [manual, setManual] = useState(false);
	const map = useMap(!!pinOf(location));
	const pin = pinOf(location);
	if (!location) return null;
	if (!pin)
		return (
			<div className="grid justify-items-start gap-1.5">
				<StatusBadge tone="warning">
					{ru ? "Точка не подтверждена" : "Nuqta tasdiqlanmagan"}
				</StatusBadge>
				<span className="type-small text-muted">
					{ru
						? "Есть только текст адреса. Уточните место у получателя."
						: "Faqat manzil matni bor. Joyni qabul qiluvchidan aniqlang."}
				</span>
			</div>
		);
	const route = yandexRoute(pin);
	async function copy() {
		try {
			await navigator.clipboard.writeText(route);
			setCopied(route);
			setManual(false);
		} catch {
			setManual(true);
		}
	}
	const link = cn(
		buttonVariants({ variant: "secondary", size: "sm" }),
		"min-h-(--size-tap)",
	);
	return (
		<div className="grid gap-2.5">
			<div className="flex flex-wrap items-center gap-2">
				{location.status === "approximate" ? (
					<StatusBadge tone="warning">
						{ru ? "Точка приблизительная" : "Nuqta taxminiy"}
						{pin.accuracy !== undefined && ` · ±${Math.round(pin.accuracy)} m`}
					</StatusBadge>
				) : (
					<StatusBadge tone="success">
						{ru ? "Точка подтверждена" : "Nuqta tasdiqlangan"}
					</StatusBadge>
				)}
			</div>
			{map && <PinPreview pin={pin} ru={ru} />}
			<div className="flex flex-wrap gap-2">
				<a className={link} href={route} target="_blank" rel="noreferrer">
					<Navigation aria-hidden="true" size={16} />
					{ru ? "Открыть в Яндекс Картах" : "Yandex Maps’da ochish"}
				</a>
				<a
					className={link}
					href={googleRoute(pin)}
					target="_blank"
					rel="noreferrer"
				>
					{ru ? "Открыть в Google Maps" : "Google Maps’da ochish"}
				</a>
				<Button
					variant="secondary"
					size="sm"
					className="min-h-(--size-tap)"
					onClick={() => void copy()}
				>
					{copied === route ? (
						<Check aria-hidden="true" size={16} />
					) : (
						<Link2 aria-hidden="true" size={16} />
					)}
					{copied === route
						? ru
							? "Ссылка скопирована"
							: "Havola nusxalandi"
						: ru
							? "Скопировать ссылку"
							: "Havolani nusxalash"}
				</Button>
			</div>
			{manual && (
				<input
					readOnly
					className={controlClass}
					aria-label={ru ? "Ссылка на маршрут" : "Yo‘nalish havolasi"}
					value={route}
					onFocus={(e) => e.currentTarget.select()}
				/>
			)}
		</div>
	);
}

/** Corrects the address of a new order. A changed text needs a new confirmed point. */
export function AddressEditor({
	path,
	version,
	address,
	location,
	ru,
	done,
}: {
	/** Address of the order in the API. */
	path: string;
	version: number;
	address: string;
	location?: DeliveryLocation | null;
	ru: boolean;
	done: () => Promise<unknown>;
}) {
	const [open, setOpen] = useState(false);
	const [text, setText] = useState(address);
	const [reason, setReason] = useState("");
	const [pin, setPin] = useState<Pin>();
	const [picking, setPicking] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<number>();
	const sent = useRef({ body: "", key: "" });
	const map = useMap(open);
	if (!open)
		return (
			<Button
				variant="secondary"
				size="sm"
				className="min-h-(--size-tap) justify-self-start"
				onClick={() => {
					setText(address);
					setPin(undefined);
					setReason("");
					setError(undefined);
					setOpen(true);
				}}
			>
				{ru ? "Изменить адрес" : "Manzilni o‘zgartirish"}
			</Button>
		);
	const current = pinOf(location);
	const same = text.trim() === address.trim();
	async function save() {
		const body = JSON.stringify({
			expected_version: version,
			address: text.trim(),
			reason: reason.trim(),
			location: pin && confirmedPin(pin),
		});
		if (sent.current.body !== body)
			sent.current = { body, key: crypto.randomUUID() };
		setBusy(true);
		setError(undefined);
		try {
			await request(path + "/address", {
				method: "PATCH",
				headers: {
					"Content-Type": "application/json",
					"Idempotency-Key": sent.current.key,
				},
				body,
			});
			await done();
			setOpen(false);
		} catch (e) {
			setError(e instanceof ApiError ? e.status : 500);
		} finally {
			setBusy(false);
		}
	}
	return (
		<form
			className="grid gap-3"
			onSubmit={(e) => {
				e.preventDefault();
				void save();
			}}
		>
			<label className="type-small font-semibold">
				{ru ? "Адрес доставки" : "Yetkazish manzili"}
				<input
					required
					pattern=".*\S.*"
					maxLength={220}
					className={controlClass}
					value={text}
					onChange={(e) => {
						setText(e.target.value);
						// The point was confirmed for another text.
						setPin(undefined);
					}}
				/>
			</label>
			<label className="type-small font-semibold">
				{ru ? "Причина" : "Sabab"}
				<input
					required
					pattern=".*\S.*"
					maxLength={200}
					className={controlClass}
					value={reason}
					onChange={(e) => setReason(e.target.value)}
				/>
			</label>
			{map && (
				<Button
					variant="secondary"
					className="justify-self-start"
					onClick={() => setPicking(true)}
				>
					{pin
						? ru
							? "Точка отмечена. Изменить"
							: "Nuqta belgilandi. O‘zgartirish"
						: ru
							? "Отметить на карте"
							: "Xaritada belgilash"}
				</Button>
			)}
			{!same && (
				<p className="m-0 type-small text-muted">
					{ru
						? "Адрес исправляется в рамках согласованного тарифа. Если зона изменилась, сначала согласуйте новый заказ с покупателем."
						: "Manzil kelishilgan tarif doirasida tuzatiladi. Hudud o‘zgargan bo‘lsa, avval mijoz bilan yangi buyurtmani kelishing."}
				</p>
			)}
			{!same && !pin && (
				<p className="m-0 type-small text-muted">
					{ru
						? "Без новой точки адрес станет неподтверждённым, старую точку курьер не увидит."
						: "Yangi nuqta belgilanmasa, manzil tasdiqlanmagan bo‘ladi. Eski nuqta kuryerga ko‘rinmaydi."}
				</p>
			)}
			{error !== undefined && (
				<p role="alert" className="m-0 text-danger">
					{error === 409
						? ru
							? "Заказ уже изменён или подтверждён. Откройте его заново."
							: "Buyurtma o‘zgargan yoki tasdiqlangan. Uni qayta oching."
						: error === 403
							? ru
								? "Нет доступа"
								: "Ruxsat yo‘q"
							: ru
								? "Не удалось сохранить. Повторите."
								: "Saqlanmadi. Qayta urining."}
				</p>
			)}
			<div className="flex flex-wrap gap-2">
				<Button type="submit" disabled={busy || (same && !pin)}>
					{ru ? "Сохранить адрес" : "Manzilni saqlash"}
				</Button>
				<Button
					variant="secondary"
					disabled={busy}
					onClick={() => setOpen(false)}
				>
					{ru ? "Назад" : "Orqaga"}
				</Button>
			</div>
			<MapPicker
				open={picking}
				initial={pin ?? (same ? current : undefined)}
				near={current}
				ru={ru}
				onClose={() => setPicking(false)}
				onConfirm={(next) => {
					setPin(next);
					setPicking(false);
				}}
			/>
		</form>
	);
}
