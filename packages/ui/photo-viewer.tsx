import { Dialog } from "@base-ui/react/dialog";
import { ChevronLeft, ChevronRight, Minus, Plus, X } from "lucide-react";
import { useState } from "react";
import Cropper from "react-easy-crop";
import { useBackButton } from "./telegram";

const maxZoom = 5;
const control =
	"grid size-12 cursor-pointer place-items-center rounded-full bg-white/15 text-white outline-none focus-visible:ring-2 focus-visible:ring-white disabled:cursor-default disabled:opacity-40";

/** Shows whole photos on the full screen. The buyer can zoom and move them. */
export function PhotoViewer({
	photos,
	start,
	name = "",
	ru,
	onClose,
}: {
	photos: string[];
	/** Index of the first photo. */
	start: number;
	name?: string;
	ru: boolean;
	onClose: () => void;
}) {
	const [at, setAt] = useState(start);
	const [zoom, setZoom] = useState(1);
	const [place, setPlace] = useState({ x: 0, y: 0 });
	/** The frame has the shape of the photo, so the photo can not leave the screen. */
	const [aspect, setAspect] = useState(1);
	useBackButton(true, onClose);
	function show(index: number) {
		setAt(index);
		setZoom(1);
		setPlace({ x: 0, y: 0 });
	}
	const step = (change: number) =>
		setZoom((now) => Math.min(maxZoom, Math.max(1, now + change)));
	return (
		<Dialog.Root
			open
			onOpenChange={(open) => {
				if (!open) onClose();
			}}
		>
			<Dialog.Portal>
				<Dialog.Popup className="fixed inset-0 z-50 flex flex-col bg-black pt-[max(env(safe-area-inset-top),var(--tg-safe-top,0px))] pb-[max(0.75rem,env(safe-area-inset-bottom),var(--tg-safe-bottom,0px))] text-white outline-none">
					<div className="flex items-center justify-between gap-3 px-3 py-2">
						<Dialog.Title className="m-0 min-w-0 truncate text-base font-semibold">
							{name || (ru ? "Фото" : "Rasm")}
						</Dialog.Title>
						<Dialog.Close
							className={control}
							aria-label={ru ? "Закрыть" : "Yopish"}
						>
							<X aria-hidden="true" size={24} />
						</Dialog.Close>
					</div>
					<div className="relative min-h-0 flex-1">
						<Cropper
							key={at}
							image={photos[at]}
							aspect={aspect}
							crop={place}
							zoom={zoom}
							maxZoom={maxZoom}
							showGrid={false}
							onCropChange={setPlace}
							onZoomChange={setZoom}
							onMediaLoaded={({ naturalWidth, naturalHeight }) =>
								setAspect(naturalWidth / naturalHeight)
							}
							style={{ cropAreaStyle: { border: 0, boxShadow: "none" } }}
							mediaProps={{ alt: name, referrerPolicy: "no-referrer" }}
							cropperProps={{
								"aria-label": ru
									? "Стрелки двигают фото"
									: "Strelkalar rasmni suradi",
							}}
						/>
					</div>
					<div className="flex items-center justify-center gap-3 px-3 pt-3">
						{photos.length > 1 && (
							<button
								type="button"
								className={control}
								disabled={at === 0}
								aria-label={ru ? "Предыдущее фото" : "Oldingi rasm"}
								onClick={() => show(at - 1)}
							>
								<ChevronLeft aria-hidden="true" size={24} />
							</button>
						)}
						<button
							type="button"
							className={control}
							disabled={zoom <= 1}
							aria-label={ru ? "Уменьшить" : "Kichraytirish"}
							onClick={() => step(-1)}
						>
							<Minus aria-hidden="true" size={22} />
						</button>
						{photos.length > 1 && (
							<output className="min-w-12 text-center font-semibold tabular-nums">
								{at + 1} / {photos.length}
							</output>
						)}
						<button
							type="button"
							className={control}
							disabled={zoom >= maxZoom}
							aria-label={ru ? "Увеличить" : "Kattalashtirish"}
							onClick={() => step(1)}
						>
							<Plus aria-hidden="true" size={22} />
						</button>
						{photos.length > 1 && (
							<button
								type="button"
								className={control}
								disabled={at === photos.length - 1}
								aria-label={ru ? "Следующее фото" : "Keyingi rasm"}
								onClick={() => show(at + 1)}
							>
								<ChevronRight aria-hidden="true" size={24} />
							</button>
						)}
					</div>
				</Dialog.Popup>
			</Dialog.Portal>
		</Dialog.Root>
	);
}
