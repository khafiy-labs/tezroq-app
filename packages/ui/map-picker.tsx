import { Dialog } from "@base-ui/react/dialog";
import { LocateFixed, Minus, Plus, X } from "lucide-react";
import { type ComponentType, useEffect, useRef, useState } from "react";
import { Button } from "./button";
import {
	type LocateProblem,
	locate,
	locationSettings,
	type Pin,
	roughFrom,
} from "./geo";
import type MapView from "./map";
import type { Camera, MapHandle } from "./map";
import { useBackButton } from "./telegram";

/** Uzbekistan. It is only a camera and never a chosen point. */
const country: Camera = { lat: 41.3, lng: 64.5, zoom: 5 };
/** Below this zoom one finger covers several houses. */
const streetZoom = 15;

/** Loads the map code. A failed download can be repeated. */
function useMapCode(attempt: number, fail: () => void) {
	const [code, setCode] = useState<{ View: ComponentType<Props> }>();
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new attempt repeats the download
	useEffect(() => {
		let live = true;
		import("./map")
			.then((m) => live && setCode({ View: m.default }))
			.catch(() => live && fail());
		return () => {
			live = false;
		};
	}, [attempt]);
	return code?.View;
}
type Props = Parameters<typeof MapView>[0];

function PinMark({ faint = false }: { faint?: boolean }) {
	return (
		<svg
			aria-hidden="true"
			viewBox="0 0 32 42"
			className={
				"pointer-events-none absolute bottom-1/2 left-1/2 h-10.5 w-8 -translate-x-1/2 text-accent drop-shadow-md " +
				(faint ? "opacity-45" : "")
			}
		>
			<path
				d="M16 1C7.7 1 1 7.6 1 15.8 1 27 16 41 16 41s15-14 15-25.2C31 7.6 24.3 1 16 1Z"
				fill="currentColor"
				stroke="#fff"
				strokeWidth="2"
			/>
			<circle cx="16" cy="16" r="5.5" fill="#fff" />
		</svg>
	);
}

/** A still map with the point in the middle. It disappears when the map cannot load. */
export function PinPreview({
	pin,
	ru,
}: {
	pin: { lat: number; lng: number };
	ru: boolean;
}) {
	const [failed, setFailed] = useState(false);
	const View = useMapCode(0, () => setFailed(true));
	if (failed)
		return (
			<p className="m-0 type-small text-muted">
				{ru
					? "Карта не загрузилась. Откройте точку в приложении карт."
					: "Xarita yuklanmadi. Nuqtani xarita ilovasida oching."}
			</p>
		);
	return (
		<div
			role="img"
			aria-label={
				ru ? "Точка доставки на карте" : "Xaritadagi yetkazish nuqtasi"
			}
			className="relative isolate h-44 overflow-hidden rounded-md bg-panel-sunken"
		>
			{View && (
				<View
					key={pin.lat + "," + pin.lng}
					still
					start={{ ...pin, zoom: 16 }}
					label=""
					ru={ru}
					onFail={() => setFailed(true)}
				/>
			)}
			<PinMark />
		</div>
	);
}

type PickerProps = {
	/** The point to correct. It counts as chosen. */
	initial?: Pin | null;
	/** Where the map opens without a chosen point. */
	near?: { lat: number; lng: number } | null;
	ru: boolean;
	onConfirm: (pin: Pin) => void;
	onClose: () => void;
};
/** Full screen map. The point is always in the middle, so it cannot leave the screen. */
export function MapPicker({ open, ...props }: PickerProps & { open: boolean }) {
	return (
		<Dialog.Root open={open} onOpenChange={(next) => !next && props.onClose()}>
			<Dialog.Portal>
				{/* A closed sheet forgets everything, so a late position has no target. */}
				<Dialog.Popup className="fixed inset-0 z-60 flex flex-col bg-panel text-ink">
					<Sheet {...props} />
				</Dialog.Popup>
			</Dialog.Portal>
		</Dialog.Root>
	);
}

function Sheet({ initial, near, ru, onConfirm, onClose }: PickerProps) {
	const [start] = useState<Camera>(() =>
		initial
			? { lat: initial.lat, lng: initial.lng, zoom: 17 }
			: near
				? { lat: near.lat, lng: near.lng, zoom: 14 }
				: country,
	);
	const [attempt, setAttempt] = useState(0);
	const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
	const [gap, setGap] = useState(false);
	const [picked, setPicked] = useState(!!initial);
	const [zoom, setZoom] = useState(start.zoom);
	const [gps, setGps] = useState<"idle" | "busy" | LocateProblem>("idle");
	const [rough, setRough] = useState<number>();
	const camera = useRef(start);
	/** The known source of the point. A pin elsewhere is manual. */
	const known = useRef<Pin | undefined>(initial ?? undefined);
	/** Every request and every manual movement get a new number. An older answer is ignored. */
	const turn = useRef(0);
	const map = useRef<MapHandle>(null);
	const View = useMapCode(attempt, () => setState("failed"));
	useBackButton(true, onClose);
	useEffect(
		() => () => {
			turn.current = -1;
		},
		[],
	);

	const at = (
		a: { lat: number; lng: number },
		b: { lat: number; lng: number },
	) => Math.abs(a.lat - b.lat) < 1e-6 && Math.abs(a.lng - b.lng) < 1e-6;
	function move(next: Camera, byHand: boolean) {
		const moved = !at(camera.current, next);
		camera.current = next;
		setZoom(next.zoom);
		if (!byHand || !moved) return;
		turn.current++;
		setPicked(true);
		setRough(undefined);
		setGps((old) => (old === "busy" ? "idle" : old));
	}
	async function find() {
		const mine = ++turn.current;
		setGps("busy");
		const answer = await locate();
		if (turn.current !== mine) return;
		if (typeof answer === "string") {
			setGps(answer);
			return;
		}
		const { accuracy = 0 } = answer;
		const next = {
			lat: answer.lat,
			lng: answer.lng,
			zoom: accuracy > 1000 ? 13 : accuracy > roughFrom ? 15 : 17,
		};
		known.current = { ...answer, source: "gps" };
		map.current?.jump(next);
		camera.current = next;
		setZoom(next.zoom);
		setPicked(true);
		setRough(accuracy > roughFrom ? Math.round(accuracy) : undefined);
		setGps("idle");
	}
	function confirm() {
		const { lat, lng } = camera.current;
		const round = (v: number) => Math.round(v * 1e6) / 1e6;
		const same = known.current && at(known.current, { lat, lng });
		onConfirm(
			same && known.current
				? known.current
				: { lat: round(lat), lng: round(lng), source: "manual" },
		);
	}

	const close = zoom >= streetZoom - 0.01;
	const hint = !picked
		? ru
			? "Двигайте карту, чтобы точка встала на место доставки."
			: "Nuqta yetkazish joyiga tushguncha xaritani suring."
		: !close
			? ru
				? "Приблизьте карту до улицы и проверьте точку."
				: "Xaritani ko‘chagacha kattalashtirib, nuqtani tekshiring."
			: rough
				? ru
					? `Точность около ${rough} м. Проверьте точку и при необходимости сдвиньте.`
					: `Aniqlik taxminan ${rough} m. Nuqtani tekshirib, kerak bo‘lsa suring.`
				: ru
					? "Проверьте, что точка стоит на месте доставки."
					: "Nuqta aynan yetkazish joyida turganini tekshiring.";
	const problems: Record<LocateProblem, string> = {
		denied: ru
			? "Нет доступа к геопозиции. Поставьте точку на карте вручную."
			: "Joylashuvga ruxsat yo‘q. Nuqtani xaritada o‘zingiz belgilang.",
		unavailable: ru
			? "Геопозиция недоступна. Поставьте точку на карте вручную."
			: "Joylashuv aniqlanmadi. Nuqtani xaritada o‘zingiz belgilang.",
		timeout: ru
			? "Геопозиция не пришла вовремя. Поставьте точку вручную или повторите."
			: "Joylashuv vaqtida kelmadi. Nuqtani o‘zingiz belgilang yoki qayta urining.",
	};
	const settings = gps === "denied" ? locationSettings() : undefined;
	const round =
		"grid size-12 cursor-pointer place-items-center rounded-full bg-panel text-ink shadow-pop disabled:cursor-default disabled:text-muted";
	return (
		<>
			<div className="flex items-center gap-3 px-4 pt-[max(0.75rem,env(safe-area-inset-top),var(--tg-safe-top,0px))] pb-3">
				<Dialog.Title className="m-0 min-w-0 flex-1 text-lg/6 font-semibold">
					{ru ? "Место доставки" : "Yetkazish nuqtasi"}
				</Dialog.Title>
				<Dialog.Close
					aria-label={ru ? "Закрыть карту" : "Xaritani yopish"}
					className="grid size-(--size-tap) cursor-pointer place-items-center rounded-[14px] bg-panel-sunken"
				>
					<X aria-hidden="true" size={20} />
				</Dialog.Close>
			</div>
			<div className="relative isolate min-h-0 flex-1 overflow-hidden bg-panel-sunken">
				{state === "failed" ? (
					<div
						role="alert"
						className="grid h-full content-center justify-items-center gap-3 p-6 text-center"
					>
						<p className="m-0 max-w-80">
							{ru
								? "Карта не загрузилась. Опишите адрес подробно текстом, магазин уточнит его у вас."
								: "Xarita yuklanmadi. Manzilni matnda batafsil yozing, do‘kon uni siz bilan aniqlashtiradi."}
						</p>
						<Button
							variant="secondary"
							onClick={() => {
								setState("loading");
								setAttempt((n) => n + 1);
							}}
						>
							{ru ? "Повторить" : "Qayta urinish"}
						</Button>
					</div>
				) : (
					<>
						{View && (
							<View
								key={attempt}
								ref={map}
								start={camera.current}
								label={
									ru
										? "Карта. Стрелки двигают, плюс и минус меняют масштаб."
										: "Xarita. Strelkalar suradi, plyus va minus masshtabni o‘zgartiradi."
								}
								ru={ru}
								onMove={move}
								onReady={() => setState("ready")}
								onFail={() => setState("failed")}
								onGap={() => setGap(true)}
							/>
						)}
						{state === "loading" ? (
							<output className="absolute inset-0 grid place-items-center bg-panel-sunken">
								{ru ? "Карта загружается…" : "Xarita yuklanmoqda…"}
							</output>
						) : (
							<>
								<PinMark faint={!picked} />
								<div className="absolute right-3 bottom-10 grid gap-2.5">
									<button
										type="button"
										className={round}
										aria-label={ru ? "Приблизить" : "Kattalashtirish"}
										onClick={() => map.current?.zoom(1)}
									>
										<Plus aria-hidden="true" size={22} />
									</button>
									<button
										type="button"
										className={round}
										aria-label={ru ? "Отдалить" : "Kichraytirish"}
										onClick={() => map.current?.zoom(-1)}
									>
										<Minus aria-hidden="true" size={22} />
									</button>
								</div>
							</>
						)}
					</>
				)}
			</div>
			<div className="grid gap-2.5 px-4 pt-3 pb-[calc(max(env(safe-area-inset-bottom),var(--tg-safe-bottom,0px))+0.75rem)]">
				{state === "failed" ? (
					<Button
						size="block"
						className="min-h-13 rounded-md"
						onClick={onClose}
					>
						{ru ? "Написать адрес" : "Manzilni yozish"}
					</Button>
				) : (
					<>
						<output className="min-h-10 text-[15px]/5 text-muted">
							{gps in problems && !picked
								? problems[gps as LocateProblem]
								: hint}
							{gap &&
								(ru
									? " Часть карты не загрузилась."
									: " Xaritaning bir qismi yuklanmadi.")}
						</output>
						{gps in problems && picked && (
							<p role="alert" className="m-0 text-[15px]/5 text-muted">
								{problems[gps as LocateProblem]}
							</p>
						)}
						{settings && (
							<Button variant="secondary" size="block" onClick={settings}>
								{ru ? "Открыть настройки" : "Sozlamalarni ochish"}
							</Button>
						)}
						<Button
							variant="secondary"
							size="block"
							className="min-h-12 rounded-md"
							aria-busy={gps === "busy"}
							disabled={state !== "ready" || gps === "busy"}
							onClick={() => void find()}
						>
							<LocateFixed aria-hidden="true" size={18} />
							{gps === "busy"
								? ru
									? "Определяем…"
									: "Aniqlanmoqda…"
								: ru
									? "Моё местоположение"
									: "Hozirgi joylashuvim"}
						</Button>
						<Button
							size="block"
							className="min-h-13 rounded-md"
							disabled={state !== "ready" || !picked || !close}
							onClick={confirm}
						>
							{ru ? "Подтвердить адрес" : "Manzilni tasdiqlash"}
						</Button>
					</>
				)}
			</div>
		</>
	);
}
