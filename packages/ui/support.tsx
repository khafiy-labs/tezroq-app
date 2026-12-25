import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { mayLeave } from "./leave";
import { request } from "./session";
import { Notice } from "./states";

/** Shows a platform admin which store is open, how long it stays open, and the exit. */
export function SupportBar({
	name,
	until,
	platform,
	ru,
}: {
	name: string;
	until: string;
	platform?: string;
	ru: boolean;
}) {
	const client = useQueryClient();
	const [now, setNow] = useState(Date.now);
	const [busy, setBusy] = useState(false);
	const [failed, setFailed] = useState(false);
	const left = Date.parse(until) - now;
	const ended = left <= 0;
	useEffect(() => {
		if (ended) {
			void client.invalidateQueries({ queryKey: ["my-stores"] });
			return;
		}
		const timer = setTimeout(() => setNow(Date.now()), Math.min(left, 15_000));
		return () => clearTimeout(timer);
	}, [client, ended, left]);
	async function leave() {
		if (!(await mayLeave())) return;
		setBusy(true);
		setFailed(false);
		try {
			await request("platform/access", { method: "DELETE" });
			location.assign(platform ?? import.meta.env.BASE_URL);
		} catch {
			setBusy(false);
			setFailed(true);
		}
	}
	const minutes = Math.max(0, Math.ceil(left / 60_000));
	return (
		<section
			aria-label={ru ? "Доступ суперадмина" : "Superadmin kirishi"}
			className="absolute inset-x-0 top-[var(--tg-safe-top,0px)] flex h-11 items-center justify-center gap-2 bg-accent px-4 type-small text-on-accent"
		>
			<span className="min-w-0 truncate">
				{ru ? "Вы в панели управления " : "Siz "}
				<strong>{name}</strong>
				{ru ? "" : " boshqaruv panelidasiz"}
			</span>
			<span className="shrink-0">
				· {minutes} {ru ? "мин" : "daqiqa"}
			</span>
			<button
				type="button"
				disabled={busy}
				onClick={() => void leave()}
				className="min-h-8 shrink-0 rounded-sm border border-on-accent bg-transparent px-3 font-semibold text-on-accent"
			>
				{ru ? "Выйти" : "Chiqish"}
			</button>
			{failed && (
				<span role="alert" className="shrink-0 font-semibold">
					{ru ? "Не вышло. Повторите" : "Chiqilmadi. Qayta urining"}
				</span>
			)}
		</section>
	);
}

export function SuspendedNotice({
	reason,
	ru,
}: {
	reason: string;
	ru: boolean;
}) {
	return (
		<div className="mb-4">
			<Notice
				tone="danger"
				title={ru ? "Магазин приостановлен" : "Do‘kon to‘xtatilgan"}
			>
				<span>{reason}</span>
				<span className="type-small text-muted">
					{ru
						? "Данные можно смотреть. Изменения и новые заказы закрыты."
						: "Ma’lumotlarni ko‘rish mumkin. O‘zgartirish va yangi buyurtmalar yopiq."}
				</span>
			</Notice>
		</div>
	);
}
