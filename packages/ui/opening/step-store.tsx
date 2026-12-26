import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ChevronDown } from "lucide-react";
import { type RefObject, useEffect, useRef, useState } from "react";
import { Button } from "../button";
import { controlClass, FormField } from "../components";
import { Card } from "../product-form";
import { ApiError, type MyStores, rememberStore } from "../session";
import { errors } from "../stores";
import {
	Choices,
	choicesFor,
	type Feature,
	industries,
	preparations,
	purchases,
	questionOf,
	recommended,
	usual,
} from "./answers";
import { useDraft } from "./draft";
import { StepBody } from "./frame";
import {
	type Answers,
	createStore,
	finishAnswers,
	type Industry,
	renameStore,
	type StepProps,
	saveAnswers,
	setupKey,
} from "./state";

type Text = [uz: string, ru: string];
const codeOf = (error: Error | null) =>
	error instanceof ApiError ? error.code : undefined;
const known: Record<string, Text> = {
	STORE_LIMIT: [
		"Bitta hisob faqat bitta do‘kon ocha oladi. Bu hisob imkoniyatdan foydalangan",
		"Один аккаунт может открыть только один магазин. Этот аккаунт уже использовал эту возможность",
	],
	STALE_SETUP: [
		"Javoblar boshqa qurilmada o‘zgargan. Tekshirib, yana davom eting",
		"Ответы изменились на другом устройстве. Проверьте их и продолжите",
	],
};
function problem(error: Error, ru: boolean): string {
	const text =
		known[codeOf(error) ?? ""] ??
		(error instanceof ApiError ? errors[error.status] : undefined);
	return (
		text?.[ru ? 1 : 0] ??
		(ru
			? "Не сохранено. Ответы остались на экране, повторите попытку"
			: "Saqlanmadi. Javoblaringiz ekranda qoldi, qayta urinib ko‘ring")
	);
}
const selectOne = (ru: boolean) =>
	ru ? "Выберите один ответ" : "Bitta javobni tanlang";
/** Moves the focus to the first wrong field after React marks it. */
function focusInvalid(form: RefObject<HTMLElement | null>) {
	requestAnimationFrame(() => {
		const invalid = form.current?.querySelector<HTMLElement>(
			"[aria-invalid=true], [data-invalid] input",
		);
		invalid?.focus();
		invalid?.scrollIntoView({ block: "center" });
	});
}

/** The name and the kind of the store. */
function About({
	name,
	industry,
	checked,
	ru,
	onName,
	onIndustry,
}: {
	name: string;
	industry?: Industry;
	/** Shows what is missing. */
	checked: boolean;
	ru: boolean;
	onName: (name: string) => void;
	onIndustry: (industry: Industry) => void;
}) {
	return (
		<>
			<FormField
				label={ru ? "Название магазина" : "Do‘kon nomi"}
				required
				error={
					checked && !name.trim()
						? ru
							? "Введите название магазина"
							: "Do‘kon nomini kiriting"
						: undefined
				}
			>
				{(props) => (
					<input
						{...props}
						className={controlClass}
						name="name"
						maxLength={120}
						autoComplete="organization"
						placeholder="Rayhon Cakes"
						value={name}
						onChange={(e) => onName(e.target.value)}
					/>
				)}
			</FormField>
			<Choices
				legend={ru ? "Что вы в основном продаёте?" : "Asosan nima sotasiz?"}
				name="setup-industry"
				choices={industries.map(([value, ...label]) => ({ value, label }))}
				value={industry}
				error={checked && !industry ? selectOne(ru) : undefined}
				required
				columns
				ru={ru}
				onChange={onIndustry}
			/>
		</>
	);
}
function Submit({
	busy,
	again,
	ru,
}: {
	busy: boolean;
	again: boolean;
	ru: boolean;
}) {
	return (
		<Button
			type="submit"
			form="opening-form"
			className="min-h-(--size-tap) px-6 justify-self-end"
			disabled={busy}
			aria-busy={busy}
		>
			{again
				? ru
					? "Повторить"
					: "Qayta urinish"
				: ru
					? "Продолжить"
					: "Davom etish"}
		</Button>
	);
}
const title = (ru: boolean) => (ru ? "О вашем магазине" : "Do‘koningiz haqida");

/** Step 1 of an account without an own store. It creates a closed store. */
export function NewStore({
	employee,
	ru,
}: {
	/** The account works in the store of another owner. */
	employee: boolean;
	ru: boolean;
}) {
	const client = useQueryClient();
	const form = useRef<HTMLFormElement>(null);
	const typed = useDraft("store");
	const { name = "", industry } = typed.value;
	const [checked, setChecked] = useState(false);
	// The server keeps the key with the draft, so a retry gives the same store also
	// after a refresh. This one is only for a draft that the server refused.
	const [ownKey] = useState(() => crypto.randomUUID());
	const sending = useRef(false);
	const create = useMutation({
		mutationFn: async (industry: Industry) => {
			if (!(await typed.flush())) throw new ApiError(0);
			const created = await createStore(
				{ name: name.trim(), industry },
				typed.draft.key ?? ownKey,
				ru,
			);
			rememberStore(created.store_id);
			await client.invalidateQueries({ queryKey: ["my-stores"] });
		},
		onSettled: () => {
			sending.current = false;
		},
		// Another tab has opened the store.
		onError: (error) =>
			codeOf(error) === "STORE_LIMIT"
				? client.invalidateQueries({ queryKey: ["my-stores"] })
				: undefined,
	});
	return (
		<StepBody
			title={title(ru)}
			hint={
				employee
					? ru
						? "Это будет ваш отдельный магазин. Работа сотрудником в другом магазине сохранится."
						: "Bu sizning alohida do‘koningiz bo‘ladi. Boshqa do‘kondagi xodimligingiz saqlanadi."
					: ru
						? "Если вас пригласили как сотрудника, откройте ссылку из письма."
						: "Xodim sifatida taklif qilingan bo‘lsangiz, xatdagi havolani oching."
			}
			action={
				<div className="flex flex-wrap-reverse items-center justify-end gap-3 [&>a]:order-first [&>a]:me-auto">
					<Submit busy={create.isPending} again={!!create.error} ru={ru} />
					{employee && (
						<Link
							to="/"
							className="inline-flex min-h-(--size-tap) items-center justify-center type-small font-semibold text-link"
						>
							{ru ? "Вернуться в панель" : "Panelga qaytish"}
						</Link>
					)}
				</div>
			}
			ru={ru}
		>
			<form
				id="opening-form"
				ref={form}
				noValidate
				onSubmit={(e) => {
					e.preventDefault();
					// A second tap can come before the button is disabled.
					if (sending.current) return;
					setChecked(!name.trim() || !industry);
					if (!name.trim() || !industry) return focusInvalid(form);
					sending.current = true;
					create.mutate(industry);
				}}
			>
				<fieldset
					disabled={create.isPending}
					className="m-0 min-w-0 border-0 p-0"
				>
					<Card title={ru ? "Магазин" : "Do‘kon"}>
						<About
							name={name}
							industry={industry}
							checked={checked}
							ru={ru}
							onName={(name) => {
								typed.set({ name });
								create.reset();
							}}
							onIndustry={(industry) => {
								typed.set({ industry });
								create.reset();
							}}
						/>
					</Card>
				</fieldset>
			</form>
			{create.error && (
				<p role="alert" className="m-0 type-small text-danger">
					{problem(create.error, ru)}
				</p>
			)}
		</StepBody>
	);
}

/** Step 1 of a draft: the store details and how the store sells. */
export function StoreStep({ store, setup, ru, next }: StepProps) {
	const i = ru ? 1 : 0;
	const id = store.store_id;
	const client = useQueryClient();
	const form = useRef<HTMLFormElement>(null);

	const typed = useDraft("store");
	const {
		name = store.name,
		// The last step keeps the typed address in this section.
		address: _address,
		logo_media: _legacyLogo,
		...edits
	} = typed.value;
	const [checked, setChecked] = useState(false);
	const [renaming, setRenaming] = useState(
		!setup.answers.industry ||
			typed.value.name !== undefined ||
			edits.industry !== undefined,
	);
	const sending = useRef(false);
	const answers: Answers = { ...setup.answers, ...edits };
	const { industry, preparation, purchase } = answers;
	const { set: keep } = typed;
	// Only fill unanswered questions. A stored false is a deliberate answer.
	const current = typed.value;
	const automatic = useRef(new Set<string>());
	useEffect(() => {
		if (sending.current) return;
		const defaults = recommended({ ...setup.answers, ...current });
		const keys = Object.keys(defaults);
		if (keys.length) {
			for (const key of keys) automatic.current.add(key);
			keep(defaults);
		}
	}, [setup.answers, current, keep]);
	const save = useMutation({
		mutationFn: async () => {
			if (!(await typed.flush())) throw new ApiError(0);
			const text = name.trim();
			if (text !== store.name) {
				await renameStore(id, text);
				client.setQueriesData<MyStores>(
					{ queryKey: ["my-stores"] },
					(data) =>
						data && {
							...data,
							stores: data.stores.map((s) =>
								s.store_id === id ? { ...s, name: text } : s,
							),
						},
				);
			}
			let saved = setup;
			if (Object.keys(edits).length) {
				saved = await saveAnswers(id, setup.version, answers, ru);
				client.setQueryData(setupKey(id), saved);
				await client.invalidateQueries({ queryKey: ["categories", id] });
			}
			if (!saved.completed_at) {
				client.setQueryData(
					setupKey(id),
					await finishAnswers(id, saved.version),
				);
				// The product step needs the new state of the questions.
				await client.invalidateQueries({ queryKey: ["my-stores"] });
			}
			typed.clear();
			return await next();
		},
		onSettled: () => {
			sending.current = false;
		},
		onError: (error) => {
			const code = codeOf(error);
			if (code === "STALE_SETUP")
				return client.invalidateQueries({ queryKey: setupKey(id) });
			// Another tab has launched the store.
			if (code === "SETUP_COMPLETED")
				return client.invalidateQueries({ queryKey: ["my-stores"] });
		},
	});
	const set = (change: Answers) => {
		for (const key of Object.keys(change)) automatic.current.delete(key);
		// When the business changes, refresh only defaults supplied on this visit.
		if (change.industry && change.industry !== industry) {
			const defaults = recommended({ industry: change.industry });
			const refresh = Object.fromEntries(
				Object.entries(defaults).filter(([key]) => automatic.current.has(key)),
			);
			keep({ ...refresh, ...change });
		} else keep(change);
		save.reset();
	};
	const advice = industry ? usual[industry] : {};
	// Ready products need no date, also in a confectionery.
	const advised =
		advice.feature === "date" && preparation === "ready"
			? undefined
			: advice.feature;
	const others = (["variants", "date"] as const).filter((f) => f !== advised);
	const feature = (key: Feature) => (
		<Choices
			key={key}
			legend={questionOf(key, industry)[i]}
			name={`setup-${key}`}
			choices={choicesFor(key, industry)}
			value={answers[key]}
			usual={advice[key]}
			columns
			ru={ru}
			onChange={(value) => set({ [key]: value })}
		/>
	);
	return (
		<StepBody
			title={title(ru)}
			hint={
				ru
					? "Пока магазин закрыт. Всё это можно изменить позже."
					: "Do‘kon hozircha yopiq turadi. Bularni keyin ham o‘zgartirish mumkin."
			}
			action={
				<>
					{save.error ? (
						<p role="alert" className="m-0 type-small text-danger">
							{problem(save.error, ru)}
						</p>
					) : (
						save.data === false && (
							<p role="alert" className="m-0 type-small text-danger">
								{ru
									? "Ответы сохранены, но следующий шаг не открылся. Повторите попытку"
									: "Javoblar saqlandi, lekin keyingi qadam ochilmadi. Qayta urinib ko‘ring"}
							</p>
						)
					)}
					<Submit
						busy={save.isPending}
						again={!!save.error || save.data === false}
						ru={ru}
					/>
				</>
			}
			ru={ru}
		>
			<form
				id="opening-form"
				ref={form}
				noValidate
				onSubmit={(e) => {
					e.preventDefault();
					if (sending.current) return;
					const missing =
						!name.trim() || !industry || !preparation || !purchase;
					setChecked(missing);
					if (missing) return focusInvalid(form);
					sending.current = true;
					save.mutate();
				}}
			>
				<fieldset
					disabled={save.isPending}
					className="m-0 grid min-w-0 gap-4 border-0 p-0"
				>
					<Card title={ru ? "Магазин" : "Do‘kon"}>
						{!renaming && (
							<div className="flex flex-wrap items-center gap-3">
								<strong className="type-body-strong text-ink">
									{store.name}
								</strong>
								<span className="text-muted">
									{industries.find(([key]) => key === industry)?.[i + 1]}
								</span>
								<Button
									variant="ghost"
									size="sm"
									className="ms-auto"
									onClick={() => setRenaming(true)}
								>
									{ru ? "Изменить" : "O‘zgartirish"}
								</Button>
							</div>
						)}
						{renaming && (
							<About
								name={name}
								industry={industry}
								checked={checked}
								ru={ru}
								onName={(value) => {
									keep({ name: value });
									save.reset();
								}}
								onIndustry={(value) => set({ industry: value })}
							/>
						)}
					</Card>
					<Card title={ru ? "Как вы продаёте" : "Qanday sotasiz"}>
						<Choices
							legend={
								ru
									? "Как вы готовите товары?"
									: "Mahsulotni qanday tayyorlaysiz?"
							}
							name="setup-preparation"
							choices={preparations}
							value={preparation}
							usual={advice.preparation}
							error={checked && !preparation ? selectOne(ru) : undefined}
							required
							ru={ru}
							onChange={(value) => set({ preparation: value })}
						/>
						{advised && feature(advised)}
						<Choices
							legend={
								ru
									? "Как клиент делает заказ?"
									: "Mijoz qanday buyurtma beradi?"
							}
							name="setup-purchase"
							choices={purchases}
							value={purchase}
							usual={advice.purchase}
							error={checked && !purchase ? selectOne(ru) : undefined}
							required
							ru={ru}
							onChange={(value) => set({ purchase: value })}
						/>
						<details
							className="group grid gap-3"
							open={others.some((key) => answers[key] !== undefined)}
						>
							<summary className="flex min-h-(--size-tap) cursor-pointer items-center gap-1 type-small font-semibold text-link">
								{ru ? "Другие возможности" : "Boshqa imkoniyatlar"}
								<ChevronDown
									aria-hidden="true"
									size={18}
									className="group-open:rotate-180"
								/>
							</summary>
							<div className="grid gap-4">{others.map(feature)}</div>
						</details>
					</Card>
				</fieldset>
			</form>
		</StepBody>
	);
}
