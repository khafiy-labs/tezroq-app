import { MediaUploader, type MediaItem } from "./components";
import { formatSize } from "./format";
import { ImageCrop, productAspect } from "./image-crop";
import {
	canRetry,
	type ImageProblem,
	type ImageQueue,
	type QueuedImage,
} from "./image-queue";

const uz = {
	choose: "Rasm tanlang",
	drop: "yoki shu yerga tashlang",
	hint: "JPG, PNG yoki WebP, har biri 10 MB gacha",
	remove: (name: string) => `${name}: olib tashlash`,
	retry: (name: string) => `${name}: qayta yuklash`,
	queued: "Navbatda",
	uploading: (percent: number) => `Yuklanmoqda, ${percent}%`,
	ready: (size: string) => `Tayyor, ${size}`,
	saved: "Saqlangan",
	image: (number: number) => `Rasm ${number}`,
	problems: {
		type: () => "Bu rasm emas. JPG, PNG yoki WebP tanlang",
		size: (size) => `${size}. Rasm 10 MB dan oshmasin`,
		image: () =>
			"Rasm o‘qilmadi yoki 16 megapikseldan katta. Boshqasini tanlang",
		expired: () => "Rasm saqlanmagan. Uni qayta tanlang",
		offline: () => "Yuklanmadi, internet uzildi",
		quota: () => "Yuklash limiti tugadi. Hisobga qayta kiring",
		plan: () =>
			"Tarifda rasmlar uchun joy qolmagan. Keraksiz rasmlarni o‘chirib, qayta yuklang",
		forbidden: () => "Rasm yuklashga ruxsat yo‘q",
		failed: () => "Yuklanmadi. Qayta urining",
	} satisfies Record<ImageProblem, (size: string) => string> as Record<
		ImageProblem,
		(size: string) => string
	>,
	wait: (names: string[]) =>
		names.length === 1
			? `${names[0]} yuklanishini kuting yoki olib tashlang`
			: `${names.length} ta rasm yuklanishini kuting yoki olib tashlang`,
};
const ru: typeof uz = {
	choose: "Выберите фото",
	drop: "или перетащите сюда",
	hint: "JPG, PNG или WebP, каждый файл до 10 МБ",
	remove: (name) => `${name}: удалить`,
	retry: (name) => `${name}: загрузить ещё раз`,
	queued: "В очереди",
	uploading: (percent) => `Загрузка, ${percent}%`,
	ready: (size) => `Готово, ${size}`,
	saved: "Сохранено",
	image: (number) => `Фото ${number}`,
	problems: {
		type: () => "Это не фото. Выберите JPG, PNG или WebP",
		size: (size) => `${size}. Фото должно быть не больше 10 МБ`,
		image: () => "Фото не читается или больше 16 мегапикселей. Выберите другое",
		expired: () => "Фото не сохранилось. Выберите его ещё раз",
		offline: () => "Не загружено, нет интернета",
		quota: () => "Лимит загрузок исчерпан. Войдите в аккаунт заново",
		plan: () =>
			"В тарифе нет места для фото. Удалите ненужные и загрузите ещё раз",
		forbidden: () => "Нет права загружать фото",
		failed: () => "Не загружено. Повторите",
	},
	wait: (names) =>
		names.length === 1
			? `Дождитесь загрузки ${names[0]} или удалите файл`
			: `Дождитесь загрузки фото (${names.length}) или удалите их`,
};

function isPending({ state }: QueuedImage) {
	return state === "queued" || state === "uploading";
}
/** Why the form cannot be saved now, or an empty text. */
export function uploadNote(items: readonly QueuedImage[], russian: boolean) {
	const names = items.filter(isPending).flatMap(({ file }) => file?.name ?? []);
	return names.length ? (russian ? ru : uz).wait(names) : "";
}
/** Explains a failed upload. */
export function imageError({ problem, file }: QueuedImage, russian: boolean) {
	return (russian ? ru : uz).problems[problem ?? "failed"](
		formatSize(file?.size ?? 0, russian ? "ru" : "uz"),
	);
}
/** Media IDs of the finished uploads. */
export function readyImages(items: readonly QueuedImage[]) {
	return items.flatMap(({ media }) => media ?? []);
}

export function ProductImages({
	queue,
	items,
	ru: russian,
	disabled,
	readOnly,
}: {
	queue: ImageQueue;
	items: readonly QueuedImage[];
	ru: boolean;
	disabled: boolean;
	readOnly?: boolean;
}) {
	const t = russian ? ru : uz;
	function text(item: QueuedImage) {
		const { state, percent, file } = item;
		if (!file) return state === "error" ? imageError(item, russian) : t.saved;
		const size = formatSize(file.size, russian ? "ru" : "uz");
		if (state === "error") return imageError(item, russian);
		if (state === "ready") return t.ready(size);
		return state === "queued" ? t.queued : t.uploading(percent);
	}
	return (
		<>
			<ImageCrop queue={queue} aspect={productAspect} ru={russian} />
			<MediaUploader
				label={t.choose}
				dropText={t.drop}
				hint={t.hint}
				disabled={disabled}
				readOnly={readOnly}
				items={items.map(
					(item, index): MediaItem => ({
						key: item.key,
						name: item.file?.name ?? t.image(index + 1),
						text: text(item),
						preview: item.preview,
						percent: item.state === "uploading" ? item.percent : undefined,
						error: item.state === "error",
						retry: canRetry(item),
					}),
				)}
				onFiles={(files) => queue.add(files)}
				onRemove={(key) => queue.remove(key)}
				onRetry={(key) => queue.retry(key)}
				removeLabel={t.remove}
				retryLabel={t.retry}
			/>
		</>
	);
}
