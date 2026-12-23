const maxSide = 1600;
const smallEnough = 300 * 1024;

/** Makes a large photo smaller before the upload. Any problem gives the original file. */
export async function shrinkImage(file: File): Promise<File> {
	if (file.size <= smallEnough) return file;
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
		// JPEG has no transparency. A browser without WebP output gives PNG.
		const type = file.type === "image/jpeg" ? "image/jpeg" : "image/webp";
		const blob = await new Promise<Blob | null>((resolve) =>
			canvas.toBlob(resolve, type, 0.85),
		);
		return blob && blob.size < file.size
			? new File([blob], file.name, { type: blob.type })
			: file;
	} catch {
		return file;
	} finally {
		bitmap?.close();
	}
}
