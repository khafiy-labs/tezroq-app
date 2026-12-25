import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ChevronDown } from "lucide-react";
import { type RefObject, useRef, useState } from "react";
import { Button } from "../button";
import { controlClass, FormField } from "../components";
import { ImagePicker, useOneImage } from "../image-picker";
import { useLoading } from "../loader";
import { Address, useOnboarding } from "../onboarding";
import { Card } from "../product-form";
import { ApiError, type MyStores, rememberStore } from "../session";
import { useStorefront } from "../settings";
import { Logo } from "../store-form";
import { errors, Failure } from "../stores";
import {
	Choices,
	type Feature,
	featureChoices,
	industries,
	preparations,
	purchases,
	questionOf,
	summaries,
	usual,
} from "./answers";
import { StepBody } from "./frame";
import {
	type Answers,
	createStore,
	finishAnswers,
	type Industry,
	renameStore,
	saveAnswers,
	setupKey,
	type StepProps,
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
			className="min-h-(--size-tap) px-6 sm:justify-self-start"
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
	const [name, setName] = useState("");
	const [industry, setIndustry] = useState<Industry>();
	const [checked, setChecked] = useState(false);
	// A retry after a lost answer repeats the key, so the server returns the same store.
	const sent = useRef({ body: "", key: "" });
	const sending = useRef(false);
	const create = useMutation({
		mutationFn: async (industry: Industry) => {
			const body = { name: name.trim(), industry };
			const text = JSON.stringify(body);
			if (sent.current.body !== text)
				sent.current = { body: text, key: crypto.randomUUID() };
			const created = await createStore(body, sent.current.key, ru);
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
				<div className="flex flex-wrap items-center gap-4 max-sm:grid">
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
							onName={(value) => {
								setName(value);
								create.reset();
							}}
							onIndustry={(value) => {
								setIndustry(value);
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

/** Step 1 of a draft: the logo, how the store sells and its address. */
export function StoreStep({ store, setup, ru, next }: StepProps) {
	const i = ru ? 1 : 0;
	const id = store.store_id;
	const client = useQueryClient();
	const form = useRef<HTMLFormElement>(null);
	const place = useRef<HTMLDivElement>(null);
	const front = useStorefront(store);
	const image = useOneImage(id);
	const address = useOnboarding(store);
	useLoading(address.isPending);
	const [name, setName] = useState(store.name);
	/** The answers of this device that the server does not have yet. */
	const [edits, setEdits] = useState<Answers>({});
	const [plain, setPlain] = useState(false);
	const [checked, setChecked] = useState(false);
	const [renaming, setRenaming] = useState(!setup.answers.industry);
	const [addressNeeded, setAddressNeeded] = useState(false);
	const sending = useRef(false);
	const answers: Answers = { ...setup.answers, ...edits };
	const { industry, preparation, purchase } = answers;
	const upload = store.permissions?.includes("media.write") ?? true;
	const { picture, uploading, queue } = image;
	const logo = picture?.preview ?? (plain ? "" : front.logo);

	const save = useMutation({
		mutationFn: async () => {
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
			if (picture?.media || plain) {
				await front.save({ logo: "", logo_media: picture?.media ?? "" });
				queue.clear();
				setPlain(false);
			}
			let saved = setup;
			if (Object.keys(edits).length) {
				saved = await saveAnswers(id, setup.version, answers, ru);
				client.setQueryData(setupKey(id), saved);
				setEdits({});
			}
			if (!saved.completed_at) {
				client.setQueryData(
					setupKey(id),
					await finishAnswers(id, saved.version),
				);
				// The product step needs the new state of the questions.
				await client.invalidateQueries({ queryKey: ["my-stores"] });
			}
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
		setEdits({ ...edits, ...change });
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
			choices={featureChoices[key]}
			value={answers[key]}
			columns
			ru={ru}
			onChange={(value) => set({ [key]: value })}
		/>
	);
	const needsAddress =
		address.data?.enabled === true && !address.data.address_set;
	// A failure of the address request must not hide a missing address.
	const addressFailed =
		!!address.error && !!setup.steps[0]?.issues.includes("ADDRESS_REQUIRED");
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
					{uploading && (
						<output className="type-small text-muted">
							{ru
								? "Дождитесь загрузки логотипа"
								: "Logotip yuklanishini kuting"}
						</output>
					)}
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
						busy={save.isPending || uploading}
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
					if (sending.current || uploading) return;
					const missing =
						!name.trim() || !industry || !preparation || !purchase;
					setChecked(missing);
					if (missing) return focusInvalid(form);
					if (needsAddress || addressFailed) {
						setAddressNeeded(true);
						requestAnimationFrame(() => {
							const field = place.current?.querySelector("input");
							field?.focus();
							place.current?.scrollIntoView({ block: "center" });
						});
						return;
					}
					sending.current = true;
					save.mutate();
				}}
			>
				<fieldset
					disabled={save.isPending}
					className="m-0 grid min-w-0 gap-4 border-0 p-0"
				>
					<Card title={ru ? "Магазин" : "Do‘kon"}>
						<div className="flex flex-wrap items-center gap-4">
							<Logo
								name={name}
								url={logo}
								className="size-18 rounded-md type-title"
							/>
							<div className="grid min-w-0 flex-[1_1_14rem] gap-2">
								{!renaming && (
									<div className="flex flex-wrap items-center gap-x-3">
										<strong className="type-body-strong text-ink">
											{store.name}
										</strong>
										<span className="text-muted">
											{industries.find(([key]) => key === industry)?.[i + 1]}
										</span>
										<Button
											variant="ghost"
											size="sm"
											onClick={() => setRenaming(true)}
										>
											{ru ? "Изменить" : "O‘zgartirish"}
										</Button>
									</div>
								)}
								{upload && (
									<ImagePicker
										image={image}
										shown={!!logo}
										label={ru ? "Файл логотипа" : "Logotip fayli"}
										hint={
											ru
												? "Логотип, необязательно. Квадратный PNG, JPG или WebP."
												: "Logotip, ixtiyoriy. Kvadrat PNG, JPG yoki WebP."
										}
										ru={ru}
										onSelect={() => {
											setPlain(false);
											save.reset();
										}}
										onRemove={() => {
											setPlain(!!front.logo);
											save.reset();
										}}
									/>
								)}
							</div>
						</div>
						{renaming && (
							<About
								name={name}
								industry={industry}
								checked={checked}
								ru={ru}
								onName={(value) => {
									setName(value);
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
						{purchase && (
							<output className="rounded-sm bg-panel-sunken p-3 type-small text-ink">
								{summaries[purchase][i]}
							</output>
						)}
						<details
							className="group grid gap-3"
							open={others.some((key) => setup.answers[key] !== undefined)}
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
			{addressFailed ? (
				<Failure
					error={address.error as Error}
					lang={ru ? "ru" : "uz-Latn"}
					retry={() => void address.refetch()}
				/>
			) : (
				address.data?.enabled && (
					<div ref={place}>
						<Card title={ru ? "Адрес магазина" : "Do‘kon manzili"}>
							{addressNeeded && needsAddress && (
								<p role="alert" className="m-0 type-small text-danger">
									{ru
										? "Сначала сохраните адрес магазина"
										: "Avval do‘kon manzilini saqlang"}
								</p>
							)}
							<Address store={store} state={address.data} ru={ru} />
						</Card>
					</div>
				)
			)}
		</StepBody>
	);
}
