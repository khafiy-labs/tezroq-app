const maxSide = 1600;
const smallEnough = 300 * 1024;

/** Files that already have their final size. */
const finished = new WeakSet<File>();

// JPEG has no transparency. A browser without WebP output gives PNG.
const encode = (canvas: HTMLCanvasElement, file: File) =>
	new Promise<Blob | null>((resolve) =>
		canvas.toBlob(
			resolve,
			file.type === "image/jpeg" ? "image/jpeg" : "image/webp",
			0.85,
		),
	);

/** Cuts `area` out of the photo. Any problem gives the original file. */
export async function cropImage(
	file: File,
	area: { x: number; y: number; width: number; height: number },
	aspect: number,
): Promise<File> {
	let bitmap: ImageBitmap | undefined;
	try {
		bitmap = await createImageBitmap(file);
		const long = Math.min(maxSide, Math.max(area.width, area.height));
		const canvas = document.createElement("canvas");
		canvas.width = Math.max(1, Math.round(long * Math.min(1, aspect)));
		canvas.height = Math.max(1, Math.round(long / Math.max(1, aspect)));
		const context = canvas.getContext("2d");
		if (!context) return file;
		context.imageSmoothingQuality = "high";
		context.drawImage(
			bitmap,
			area.x,
			area.y,
			area.width,
			area.height,
			0,
			0,
			canvas.width,
			canvas.height,
		);
		const blob = await encode(canvas, file);
		if (!blob) return file;
		const cut = new File([blob], file.name, { type: blob.type });
		finished.add(cut);
		return cut;
	} catch {
		return file;
	} finally {
		bitmap?.close();
	}
}

/** Makes a large photo smaller before the upload. Any problem gives the original file. */
export async function shrinkImage(file: File): Promise<File> {
	if (file.size <= smallEnough || finished.has(file)) return file;
	let bitmap: ImageBitmap | undefined;
	try {
		bitmap = await createImageBitmap(file);
		const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
		const canvas = document.createElement("canvas");
		canvas.width = Math.max(1, Math.round(bitmap.width * scale));
		canvas.height = Math.max(1, Math.round(bitmap.height * scale));
		const context = canvas.getContext("2d");
		if (!context) return file;
		context.imageSmoothingQuality = "high";
		context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
		const blob = await encode(canvas, file);
		return blob && blob.size < file.size
			? new File([blob], file.name, { type: blob.type })
			: file;
	} catch {
		return file;
	} finally {
		bitmap?.close();
	}
}

/** A JPEG or PNG for Telegram. A large photo or another type becomes a smaller JPEG. */
export async function chatPhoto(file: File): Promise<File> {
	const accepted = file.type === "image/jpeg" || file.type === "image/png";
	if (accepted && file.size <= smallEnough) return file;
	let bitmap: ImageBitmap | undefined;
	try {
		bitmap = await createImageBitmap(file);
		const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
		const canvas = document.createElement("canvas");
		canvas.width = Math.max(1, Math.round(bitmap.width * scale));
		canvas.height = Math.max(1, Math.round(bitmap.height * scale));
		const context = canvas.getContext("2d");
		if (!context) return file;
		context.fillStyle = "white";
		context.fillRect(0, 0, canvas.width, canvas.height);
		context.imageSmoothingQuality = "high";
		context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
		const blob = await new Promise<Blob | null>((resolve) =>
			canvas.toBlob(resolve, "image/jpeg", 0.85),
		);
		if (!blob || (accepted && blob.size >= file.size)) return file;
		return new File([blob], "photo.jpg", { type: "image/jpeg" });
	} catch {
		return file;
	} finally {
		bitmap?.close();
	}
}
