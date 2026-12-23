import { Dialog } from "@base-ui/react/dialog";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import Cropper, { type Area } from "react-easy-crop";
import { Button } from "./button";
import { SheetGrip, sheetClass } from "./components";
import type { ImageQueue, QueuedImage } from "./image-queue";
import { cropImage } from "./image-shrink";

/** Shape of a product card in the Mini App. */
export const productAspect = 4 / 5;
const maxZoom = 4;

/** Asks for the visible part of each new image of the queue, one image at a time. */
export function ImageCrop({
	queue,
	aspect,
	ru,
}: {
	queue: ImageQueue;
	/** Width divided by height. */
	aspect: number;
	ru: boolean;
}) {
	const items = useSyncExternalStore(queue.subscribe, queue.snapshot);
	const item = items.find(({ uncut }) => uncut);
	return (
		item && (
			<Step key={item.key} queue={queue} item={item} aspect={aspect} ru={ru} />
		)
	);
}

function Step({
	queue,
	item: { key, file, preview = "" },
	aspect,
	ru,
}: {
	queue: ImageQueue;
	item: QueuedImage;
	aspect: number;
	ru: boolean;
}) {
	const [open, setOpen] = useState(false);
	const [busy, setBusy] = useState(false);
	const [crop, setCrop] = useState({ x: 0, y: 0 });
	const [zoom, setZoom] = useState(1);
	const area = useRef<Area>(undefined);
	useEffect(() => {
		const image = new Image();
		image.onload = () => {
			const { naturalWidth: width, naturalHeight: height } = image;
			if (Math.abs(width / height / aspect - 1) < 0.01) queue.cut(key);
			else setOpen(true);
		};
		// The server explains what is wrong with the file.
		image.onerror = () => queue.cut(key);
		image.src = preview;
		return () => {
			image.onload = null;
			image.onerror = null;
		};
	}, [queue, key, preview, aspect]);
	if (!open || !file) return null;
	async function done() {
		if (!file || !area.current) return;
		setBusy(true);
		queue.cut(key, await cropImage(file, area.current, aspect));
	}
	return (
		<Dialog.Root
			open
			// A tap beside the sheet must not lose the image.
			disablePointerDismissal
			onOpenChange={(next) => {
				if (!next && !busy) queue.remove(key);
			}}
		>
			<Dialog.Portal>
				<Dialog.Backdrop className="fixed inset-0 z-50 bg-scrim" />
				<Dialog.Popup className={sheetClass}>
					<div className="grid min-w-0 gap-4">
						<SheetGrip />
						<div className="grid gap-1">
							<Dialog.Title className="m-0 type-heading text-ink">
								{ru ? "Обрежьте фото" : "Rasmni qirqing"}
							</Dialog.Title>
							<Dialog.Description className="m-0 text-muted">
								{ru
									? "Покупатель увидит то, что внутри рамки. Двигайте и увеличивайте фото."
									: "Xaridor ramka ichidagi qismni ko‘radi. Rasmni suring va kattalashtiring."}
							</Dialog.Description>
						</div>
						<div className="relative h-[min(52dvh,24rem)] overflow-hidden rounded-md bg-black">
							<Cropper
								image={preview}
								aspect={aspect}
								crop={crop}
								zoom={zoom}
								maxZoom={maxZoom}
								onCropChange={setCrop}
								onZoomChange={setZoom}
								onCropAreaChange={(_, pixels) => {
									area.current = pixels;
								}}
								cropperProps={{
									"aria-label": ru
										? "Рамка. Стрелки двигают фото"
										: "Ramka. Strelkalar rasmni suradi",
								}}
							/>
						</div>
						<label className="flex min-h-(--size-tap) items-center gap-3">
							<span className="type-small text-muted">
								{ru ? "Масштаб" : "Kattalashtirish"}
							</span>
							<input
								type="range"
								min={1}
								max={maxZoom}
								step={0.01}
								value={zoom}
								onChange={(e) => setZoom(Number(e.target.value))}
								className="min-w-0 flex-1 accent-accent"
							/>
						</label>
						<div className="flex flex-wrap gap-2">
							<Button
								variant="secondary"
								className="min-h-(--size-tap) flex-[1_1_9rem]"
								disabled={busy}
								onClick={() => queue.remove(key)}
							>
								{ru ? "Отмена" : "Bekor qilish"}
							</Button>
							<Button
								className="min-h-(--size-tap) flex-[1_1_9rem]"
								disabled={busy}
								onClick={() => void done()}
							>
								{ru ? "Обрезать" : "Qirqish"}
							</Button>
						</div>
					</div>
				</Dialog.Popup>
			</Dialog.Portal>
		</Dialog.Root>
	);
}
