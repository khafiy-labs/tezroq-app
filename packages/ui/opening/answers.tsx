// The questions of the store step. The sales terms page uses some of them again.
import { useId } from "react";
import { cn } from "../cn";
import type { Answers, Industry, Purchase } from "./state";

type Text = [uz: string, ru: string];
export type Feature = "variants" | "date";

export const industries: [Industry, ...Text][] = [
	["clothing", "Kiyim", "Одежда"],
	["confectionery", "Qandolat", "Кондитерские изделия"],
	["cosmetics", "Kosmetika", "Косметика"],
	["flowers", "Gullar", "Цветы"],
	["furniture", "Mebel", "Мебель"],
	["other", "Boshqa", "Другое"],
];
/** Recommendations do not overwrite deliberately answered questions. */
export const usual: Record<
	Industry,
	Pick<Answers, "preparation" | "purchase" | "variants" | "date"> & {
		feature?: Feature;
	}
> = {
	clothing: {
		preparation: "ready",
		purchase: "self",
		variants: true,
		date: false,
		feature: "variants",
	},
	confectionery: {
		preparation: "made",
		purchase: "quote",
		variants: true,
		date: true,
		feature: "date",
	},
	cosmetics: {
		preparation: "ready",
		purchase: "self",
		variants: true,
		date: false,
		feature: "variants",
	},
	flowers: {
		preparation: "both",
		purchase: "both",
		variants: true,
		date: true,
		feature: "date",
	},
	furniture: {
		preparation: "made",
		purchase: "quote",
		variants: false,
		date: true,
		feature: "date",
	},
	other: {
		preparation: "ready",
		purchase: "self",
		variants: false,
		date: false,
	},
};
export const suggestedAttributes: Partial<Record<Industry, Text[]>> = {
	clothing: [
		["Rang", "Цвет"],
		["O‘lcham", "Размер"],
	],
	confectionery: [
		["Vazn", "Вес"],
		["Ta’m", "Вкус"],
	],
	cosmetics: [
		["Rang", "Цвет"],
		["Hajm", "Объём"],
	],
	flowers: [
		["Rang", "Цвет"],
		["Hajm", "Объём"],
	],
};
export function recommended(answers: Answers): Answers {
	if (!answers.industry) return {};
	const { feature: _, ...defaults } = usual[answers.industry];
	return Object.fromEntries(
		Object.entries(defaults).filter(
			([key]) => answers[key as keyof Answers] === undefined,
		),
	) as Answers;
}

export type Choice<T> = { value: T; label: Text; hint?: Text };
export const preparations: Choice<NonNullable<Answers["preparation"]>>[] = [
	{
		value: "ready",
		label: ["Tayyor mahsulot sotaman", "Продаю готовые товары"],
	},
	{
		value: "made",
		label: ["Buyurtma tushgach tayyorlayman", "Изготавливаю после заказа"],
	},
	{ value: "both", label: ["Ikkalasi ham", "И то, и другое"] },
];
export const purchases: Choice<Purchase>[] = [
	{
		value: "self",
		label: ["O‘zi rasmiylashtiradi", "Оформляет сам"],
		hint: ["Narx va mavjudlik aniq", "Цена и наличие известны"],
	},
	{
		value: "quote",
		label: ["Avval kelishish", "Сначала договориться"],
		hint: [
			"Narx, muddat yoki mavjudlikni aniqlayman",
			"Уточняю цену, срок или наличие",
		],
	},
	{
		value: "both",
		label: ["Ikkala usul", "Оба способа"],
		hint: [
			"Xaridor o‘zi buyurtma beradi yoki savol yozadi",
			"Покупатель заказывает сам или задаёт вопрос",
		],
	},
];
export const summaries: Record<Purchase, Text> = {
	self: [
		"Xaridor savatni o‘zi rasmiylashtiradi. Siz buyurtmani tasdiqlaysiz.",
		"Покупатель сам оформляет корзину. Вы подтверждаете заказ.",
	],
	quote: [
		"Xaridor avval sizga yozadi. Siz narx va muddatni kelishasiz. Kelishmasdan buyurtma berilmaydi.",
		"Покупатель сначала пишет вам. Вы согласуете цену и срок. Без этого заказ не оформить.",
	],
	both: [
		"Xaridor savatni o‘zi rasmiylashtiradi yoki savol yozadi. Siz buyurtmani tasdiqlaysiz va savolga javob berasiz.",
		"Покупатель сам оформляет корзину или задаёт вопрос. Вы подтверждаете заказ и отвечаете.",
	],
};
export function questionOf(feature: Feature, industry?: Industry): Text {
	if (feature === "date")
		return [
			"Xaridordan kerakli sanani so‘raysizmi?",
			"Спрашивать у покупателя нужную дату?",
		];
	return industry === "cosmetics"
		? [
				"Hajm yoki tus bo‘yicha qoldiqni alohida yuritasizmi?",
				"Вести остатки отдельно по объёму или оттенку?",
			]
		: [
				"Rang va o‘lcham bo‘yicha qoldiqni alohida yuritasizmi?",
				"Вести остатки отдельно по цвету и размеру?",
			];
}
export const featureChoices: Record<Feature, Choice<boolean>[]> = {
	variants: [
		{ value: true, label: ["Variantlarni qo‘shish", "Добавить варианты"] },
		{ value: false, label: ["Hozircha kerak emas", "Пока не нужно"] },
	],
	date: [
		{ value: true, label: ["Sanani so‘rash", "Спрашивать дату"] },
		{ value: false, label: ["Hozircha kerak emas", "Пока не нужно"] },
	],
};

export function Choices<T extends string | boolean>({
	legend,
	name,
	choices,
	value,
	usual,
	error,
	required,
	columns,
	ru,
	onChange,
}: {
	legend: string;
	name: string;
	choices: Choice<T>[];
	value?: T;
	/** The usual answer of this kind of store. */
	usual?: T;
	error?: string;
	required?: boolean;
	columns?: boolean;
	ru: boolean;
	onChange: (value: T) => void;
}) {
	const id = useId();
	const lang = ru ? 1 : 0;
	return (
		<fieldset
			className="m-0 grid min-w-0 gap-2 border-0 p-0"
			aria-describedby={error ? id : undefined}
			data-invalid={error ? true : undefined}
		>
			<legend className="mb-2 p-0 type-small font-semibold text-ink">
				{legend}
				{required && (
					<span aria-hidden="true" className="ms-0.5 text-danger">
						*
					</span>
				)}
			</legend>
			<div className={cn("grid gap-2", columns && "grid-cols-2")}>
				{choices.map((choice) => (
					<label
						key={String(choice.value)}
						className="flex min-h-(--size-tap) min-w-0 cursor-pointer items-center gap-3 rounded-sm border border-border bg-panel px-3 py-2 has-checked:border-accent has-checked:bg-accent-soft has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-focus"
					>
						<input
							type="radio"
							name={name}
							className="m-0 size-5 shrink-0 accent-accent"
							checked={choice.value === value}
							onChange={() => onChange(choice.value)}
						/>
						<span className="grid min-w-0 gap-0.5">
							<span className="font-semibold wrap-anywhere text-ink">
								{choice.label[lang]}
							</span>
							{choice.hint && (
								<span className="type-small text-muted">
									{choice.hint[lang]}
								</span>
							)}
							{choice.value === usual && (
								<span className="type-caption text-muted">
									{ru ? "Рекомендуем" : "Tavsiya"}
								</span>
							)}
						</span>
					</label>
				))}
			</div>
			{error && (
				<span id={id} className="type-small text-danger">
					{error}
				</span>
			)}
		</fieldset>
	);
}
