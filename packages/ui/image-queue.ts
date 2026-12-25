import { imageTypes } from "./components";
import { shrinkImage } from "./image-shrink";
import { ApiError, request, sendFile } from "./session";

export type ImageProblem =
	| "type"
	| "size"
	/** The server cannot read the file as an image. */
	| "image"
	/** The server deleted an upload that no product used for one day. */
	| "expired"
	| "offline"
	| "quota"
	/** The plan of the store has no room for the file. */
	| "plan"
	| "forbidden"
	| "failed";
export type QueuedImage = {
	key: string;
	/** Missing for an image that the product already has. */
	file?: File;
	/** URL of a file that the server can take. */
	preview?: string;
	state: "queued" | "uploading" | "ready" | "error";
	percent: number;
	problem?: ImageProblem;
	/** Media ID of a finished upload. */
	media?: string;
	/** Waits until the employee chooses the visible part. */
	uncut?: boolean;
};
export const maxImageBytes = 10 * 1024 * 1024;
/** The server refuses a third upload of the same user with UPLOAD_LIMIT. */
const parallel = 2;
const maxTries = 5;

function problemOf(error: unknown): ImageProblem {
	if (!(error instanceof ApiError)) return "failed";
	if (error.status === 0) return "offline";
	if (error.plan) return "plan";
	if (error.status === 422) return "image";
	if (error.code === "SESSION_QUOTA") return "quota";
	if (error.status === 403) return "forbidden";
	return "failed";
}
/** Another attempt with the same file can succeed. */
export function canRetry({ problem }: QueuedImage) {
	return problem === "offline" || problem === "failed" || problem === "plan";
}
function pause(ms: number, signal: AbortSignal) {
	return new Promise<void>((resolve) => {
		const timer = setTimeout(resolve, ms);
		signal.addEventListener("abort", () => {
			clearTimeout(timer);
			resolve();
		});
	});
}

/** Uploads the images of one form, two at a time. An error stops only its own image. */
export class ImageQueue {
	items: readonly QueuedImage[] = [];
	private readonly root: string;
	private readonly active = new Map<string, AbortController>();
	/** Reserved media IDs. A retry uses the same one. */
	private readonly reserved = new Map<string, string>();
	private readonly listeners = new Set<() => void>();

	constructor(store: string) {
		this.root = `stores/${encodeURIComponent(store)}/media/`;
	}

	readonly subscribe = (notify: () => void) => {
		this.listeners.add(notify);
		return () => {
			this.listeners.delete(notify);
		};
	};
	readonly snapshot = () => this.items;

	private change(items: readonly QueuedImage[]) {
		this.items = items;
		for (const notify of this.listeners) notify();
	}
	private update(key: string, change: Partial<QueuedImage>) {
		this.change(
			this.items.map((item) =>
				item.key === key ? { ...item, ...change } : item,
			),
		);
	}

	/** Adds images that the product already has. */
	load(media: string[]) {
		this.change([
			...this.items,
			...media.map(
				(id): QueuedImage => ({
					key: id,
					state: "ready",
					percent: 100,
					media: id,
				}),
			),
		]);
	}
	/**
	 * The server gives a preview only to the employee who uploaded the image.
	 * `restored` has the uploads of an earlier visit, which can be gone.
	 */
	loadPreviews(restored: readonly string[] = []) {
		for (const { key, file, media, preview } of this.items)
			if (!file && media && !preview)
				request<{ preview_url?: string }>(
					this.root + encodeURIComponent(media),
				).then(
					({ preview_url }) => this.update(key, { preview: preview_url }),
					(error) => {
						if (
							restored.includes(media) &&
							error instanceof ApiError &&
							error.status === 404
						)
							this.update(key, {
								state: "error",
								problem: "expired",
								media: undefined,
							});
					},
				);
	}
	/** Applies the changes of another employee and keeps the changes of this form. */
	merge(before: string[], now: string[]) {
		for (const { key, media } of this.items)
			if (media && before.includes(media) && !now.includes(media))
				this.remove(key);
		this.load(
			now.filter(
				(id) =>
					!before.includes(id) && this.items.every(({ media }) => media !== id),
			),
		);
	}

	add(files: File[]) {
		this.change([
			...this.items,
			...files.map((file): QueuedImage => {
				const problem = !imageTypes.includes(file.type)
					? "type"
					: file.size > maxImageBytes
						? "size"
						: undefined;
				return {
					key: crypto.randomUUID(),
					file,
					percent: 0,
					...(problem
						? { state: "error", problem }
						: {
								state: "queued",
								preview: URL.createObjectURL(file),
								uncut: true,
							}),
				};
			}),
		]);
	}
	/** Starts the upload of a new image. `file` is its visible part. */
	cut(key: string, file?: File) {
		const item = this.items.find((other) => other.key === key);
		if (!item?.uncut) return;
		if (file && item.preview) URL.revokeObjectURL(item.preview);
		this.update(key, {
			uncut: false,
			...(file && { file, preview: URL.createObjectURL(file) }),
		});
		this.pump();
	}
	retry(key: string) {
		this.update(key, { state: "queued", percent: 0, problem: undefined });
		this.pump();
	}
	remove(key: string) {
		const item = this.items.find((other) => other.key === key);
		if (item?.file && item.preview) URL.revokeObjectURL(item.preview);
		this.change(this.items.filter((other) => other.key !== key));
		this.active.get(key)?.abort();
		this.reserved.delete(key);
	}
	/** Stops every upload when the form closes. */
	clear() {
		for (const { key } of this.items) this.remove(key);
	}

	private pump() {
		for (const item of this.items) {
			if (this.active.size >= parallel) return;
			if (
				item.file &&
				!item.uncut &&
				item.state === "queued" &&
				!this.active.has(item.key)
			)
				void this.run(item.key, item.file);
		}
	}
	private async run(key: string, file: File) {
		const stop = new AbortController();
		this.active.set(key, stop);
		this.update(key, { state: "uploading" });
		try {
			const media = await this.upload(key, file, stop.signal);
			this.update(key, { state: "ready", percent: 100, media });
		} catch (error) {
			this.update(key, { state: "error", problem: problemOf(error) });
		} finally {
			this.active.delete(key);
			this.pump();
		}
	}
	private async upload(key: string, file: File, signal: AbortSignal) {
		const small = await shrinkImage(file);
		for (let tries = 1; ; tries++) {
			let id = this.reserved.get(key);
			if (!id) {
				id = (
					await request<{ id: string }>(this.root + "uploads", {
						method: "POST",
						signal,
					})
				).id;
				if (!signal.aborted) this.reserved.set(key, id);
			}
			try {
				await sendFile(`${this.root}${id}/complete`, small, signal, (percent) =>
					// The server still checks the image after the last byte.
					this.update(key, { percent: Math.min(percent, 99) }),
				);
				return id;
			} catch (error) {
				if (
					signal.aborted ||
					tries === maxTries ||
					!(error instanceof ApiError) ||
					error.plan
				)
					throw error;
				if (error.code === "UPLOAD_LIMIT") {
					// Another tab uploads too, or the server still ends a stopped upload.
					await pause(1000 * tries, signal);
					if (signal.aborted) throw error;
				} else if (error.status === 409 && (await this.finished(id, signal)))
					return id;
				else if (error.status === 409 || error.status === 404)
					// The reservation expired, or a lost upload still holds it.
					this.reserved.delete(key);
				else throw error;
				this.update(key, { percent: 0 });
			}
		}
	}
	/** The upload succeeded earlier, but its answer was lost. */
	private async finished(id: string, signal: AbortSignal) {
		try {
			await request(this.root + id, { signal });
			return true;
		} catch (error) {
			if (error instanceof ApiError && error.status === 404) return false;
			throw error;
		}
	}
}
