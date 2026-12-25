import { Upload } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button } from "./button";
import { imageTypes } from "./components";
import { ImageCrop } from "./image-crop";
import { canRetry, ImageQueue } from "./image-queue";
import { imageError } from "./product-images";

/** The upload of a form that has one image. `restored` is an upload of an earlier visit. */
export function useOneImage(store: string, restored?: string) {
	const [queue] = useState(() => {
		const images = new ImageQueue(store);
		if (restored) images.load([restored]);
		return images;
	});
	const [picture] = useSyncExternalStore(queue.subscribe, queue.snapshot);
	useEffect(() => {
		queue.loadPreviews(queue.items.flatMap(({ media }) => media ?? []));
		return () => queue.clear();
	}, [queue]);
	const uploading =
		picture?.state === "queued" || picture?.state === "uploading";
	return { queue, picture, uploading };
}

/** Selects, repeats and removes the image, and explains its state. */
export function ImagePicker({
	image: { queue, picture, uploading },
	shown,
	label,
	hint,
	ru,
	onSelect,
	onRemove,
}: {
	image: ReturnType<typeof useOneImage>;
	/** The form shows an image now, saved or new. */
	shown: boolean;
	/** Accessible name of the file input. */
	label: string;
	hint: string;
	ru: boolean;
	onSelect: () => void;
	onRemove: () => void;
}) {
	const file = useRef<HTMLInputElement>(null);
	return (
		<>
			<ImageCrop queue={queue} aspect={1} ru={ru} />
			<div className="flex flex-wrap gap-2">
				<input
					ref={file}
					type="file"
					hidden
					accept={imageTypes.join(",")}
					aria-label={label}
					onChange={(e) => {
						const chosen = [...(e.target.files ?? [])].slice(0, 1);
						e.target.value = "";
						if (!chosen.length) return;
						queue.clear();
						queue.add(chosen);
						onSelect();
					}}
				/>
				<Button variant="secondary" onClick={() => file.current?.click()}>
					<Upload aria-hidden="true" size={16} />
					{ru ? "Загрузить фото" : "Rasm yuklash"}
				</Button>
				{picture && canRetry(picture) && (
					<Button variant="ghost" onClick={() => queue.retry(picture.key)}>
						{ru ? "Повторить" : "Qayta urinish"}
					</Button>
				)}
				{(shown || picture) && (
					<Button
						variant="ghost"
						onClick={() => {
							queue.clear();
							onRemove();
						}}
					>
						{ru ? "Удалить" : "O‘chirish"}
					</Button>
				)}
			</div>
			{picture?.state === "error" ? (
				<p role="alert" className="m-0 type-small text-danger">
					{imageError(picture, ru)}
				</p>
			) : (
				<p className="m-0 type-small text-muted">
					{uploading
						? ru
							? `Загрузка, ${picture?.percent}%`
							: `Yuklanmoqda, ${picture?.percent}%`
						: hint}
				</p>
			)}
		</>
	);
}
