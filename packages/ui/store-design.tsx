import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Check, Package, Plus, Search } from "lucide-react";
import { useState } from "react";
import { canOpen, extra } from "./admin";
import { Button, buttonVariants } from "./button";
import { cn } from "./cn";
import { controlClass, fieldLabel } from "./components";
import { formatMoney, initials, type Money } from "./format";
import { Switch } from "./inputs";
import { Card } from "./product-form";
import { ApiError, type Language, request, type Store } from "./session";
import { changed, SaveBar, type Storefront, useStorefront } from "./settings";
import { storePreviewStyle, storeTheme } from "./store-theme";
import { useDocumentScheme } from "./storefront";
import { Failure } from "./stores";

const colors = [
	["#166a57", "Yashil", "Зелёный"],
	["#15161a", "Qora", "Чёрный"],
	["#b83a14", "G‘isht", "Кирпичный"],
	["#1f5fd6", "Ko‘k", "Синий"],
	["#6b3fd4", "Binafsha", "Фиолетовый"],
	["#c2253c", "Qizil", "Красный"],
	["#f5b81f", "Sariq", "Жёлтый"],
] as const;
const rules = [
	[
		"open",
		"Do‘kon ochiq",
		"Магазин открыт",
		"O‘chirilsa, vitrina ko‘rinadi, lekin buyurtma berib bo‘lmaydi.",
		"Если выключить, витрина видна, но заказать нельзя.",
	],
	[
		"require_name",
		"Ism majburiy",
		"Имя обязательно",
		"Xaridor ismini yozmasa, buyurtma yuborilmaydi.",
		"Без имени заказ не отправится.",
	],
	[
		"require_phone",
		"Telefon majburiy",
		"Телефон обязателен",
		"Buyurtmani tasdiqlash uchun qo‘ng‘iroq qilasiz.",
		"Нужен, чтобы подтвердить заказ звонком.",
	],
	[
		"comment",
		"Izoh maydoni",
		"Поле для комментария",
		"Xaridor istagini yozib qoldiradi. To‘ldirish ixtiyoriy.",
		"Покупатель может написать пожелание. Поле необязательное.",
	],
] as const;
const layouts = [
	[
		"grid",
		"Ikki ustun",
		"Две колонки",
		"Rasm muhim bo‘lsa",
		"Когда важно фото",
	],
	[
		"list",
		"Ro‘yxat",
		"Список",
		"Nom va narx muhim bo‘lsa",
		"Когда важны название и цена",
	],
] as const;

/** What a store needs before it takes orders: the text, the page and its name. */
const needs: Record<string, [uz: string, ru: string, path: string]> = {
	product: [
		"Do‘konni ochish uchun kamida bitta mahsulotni e’lon qiling.",
		"Чтобы открыть магазин, опубликуйте хотя бы один товар.",
		"products",
	],
	sales_policy: [
		"Do‘konni ochish uchun savdo shartlarini yoqing.",
		"Чтобы открыть магазин, включите условия продажи.",
		"terms",
	],
};

export function Design({ store, lang }: { store: Store; lang: Language }) {
	const front = useStorefront(store);
	if (front.query.error)
		return (
			<Failure
				error={front.query.error}
				lang={lang}
				retry={() => void front.query.refetch()}
			/>
		);
	if (!front.query.data) return null;
	return <Fields front={front} store={store} ru={lang === "ru"} />;
}

function Fields({
	front,
	store,
	ru,
}: {
	front: ReturnType<typeof useStorefront>;
	store: Store;
	ru: boolean;
}) {
	const [draft, setDraft] = useState<Partial<Storefront>>({});
	const [view, setView] = useState<"shop" | "form">("shop");
	const products = usePreviewProducts(store, ru);
	const scheme = useDocumentScheme();
	const values = { ...front.values, ...draft };
	const changes = changed(front.values, draft);
	const dirty = Object.keys(changes).length > 0;
	const save = useMutation({
		mutationFn: () => front.save(changes),
		onSuccess: () => setDraft({}),
	});
	function set(change: Partial<Storefront>) {
		setDraft({ ...draft, ...change });
		save.reset();
	}
	const color = values.color.toLowerCase();
	const need =
		save.error instanceof ApiError && save.error.code === "STORE_NOT_READY"
			? needs[save.error.field ?? ""]
			: undefined;
	return (
		<form
			className="grid items-start gap-4 lg:gap-6 xl:grid-cols-[minmax(0,1fr)_23.75rem]"
			onSubmit={(e) => {
				e.preventDefault();
				if (dirty) save.mutate();
			}}
		>
			<fieldset
				disabled={save.isPending}
				className="m-0 grid min-w-0 gap-4 border-0 p-0"
			>
				<Card
					title={ru ? "Оформление витрины" : "Vitrina ko‘rinishi"}
					hint={
						ru
							? "Цвет кнопок и значков на витрине."
							: "Rang vitrinadagi tugmalar va belgilarga qo‘llanadi."
					}
				>
					<div className="flex flex-wrap items-center gap-3">
						<div className="grid min-w-0 flex-[4_1_18rem] grid-cols-7 gap-1">
							{colors.map(([hex, uz, rus]) => (
								<button
									key={hex}
									type="button"
									aria-label={ru ? rus : uz}
									aria-pressed={color === hex}
									onClick={() => set({ color: hex })}
									className="group h-12 min-w-0 rounded-sm border-2 border-transparent bg-transparent p-1 aria-pressed:border-ink"
								>
									<span
										style={{ backgroundColor: hex }}
										className="grid size-full place-items-center rounded-xs border border-divider"
									>
										<span className="hidden size-5 place-items-center rounded-full bg-panel text-ink group-aria-pressed:grid">
											<Check aria-hidden="true" size={13} strokeWidth={3} />
										</span>
									</span>
								</button>
							))}
						</div>
						<label className="flex flex-auto items-center gap-2.5 type-small font-semibold text-ink">
							<input
								className="h-10 w-14 cursor-pointer rounded-sm border border-border bg-panel p-1"
								type="color"
								value={values.color}
								onChange={(e) => set({ color: e.target.value })}
							/>
							{ru ? "Другой цвет" : "Boshqa rang"}
							<span className="ms-auto text-muted tabular-nums uppercase">
								{values.color}
							</span>
						</label>
					</div>
					{storeTheme(values.color, scheme).adjusted && (
						<p className="m-0 type-small text-muted">
							{ru
								? "Цвет немного изменён, чтобы текст читался"
								: "Rang matn o‘qilishi uchun biroz o‘zgartirildi"}
						</p>
					)}
					<fieldset className="m-0 min-w-0 border-0 p-0">
						<legend className="mb-2 p-0 type-small font-semibold text-ink">
							{ru ? "Расположение товаров" : "Mahsulotlar joylashuvi"}
						</legend>
						<div className="grid gap-3 sm:grid-cols-2">
							{layouts.map(([key, uz, rus, hint, hintRu]) => (
								<button
									key={key}
									type="button"
									aria-pressed={values.layout === key}
									onClick={() => {
										set({ layout: key });
										setView("shop");
									}}
									className="group flex min-h-18 items-center gap-3.5 rounded-sm border border-divider bg-panel px-4 py-3 text-start text-ink hover:bg-panel-sunken aria-pressed:border-accent aria-pressed:bg-accent-soft"
								>
									<LayoutIcon list={key === "list"} />
									<span className="grid min-w-0">
										<span className="font-semibold">{ru ? rus : uz}</span>
										<span className="type-small text-muted">
											{ru ? hintRu : hint}
										</span>
									</span>
								</button>
							))}
						</div>
					</fieldset>
				</Card>
				<Card
					title={ru ? "Форма заказа" : "Buyurtma formasi"}
					hint={
						ru
							? "Чем меньше полей, тем проще заказать."
							: "Maydon qancha kam bo‘lsa, buyurtma berish shuncha oson."
					}
				>
					<div className="grid">
						{rules.map(([key, uz, rus, hint, hintRu]) => (
							<Switch
								key={key}
								className="min-h-18 justify-between gap-4 border-divider py-2.5 not-first:border-t"
								aria-label={ru ? rus : uz}
								checked={values[key]}
								onChange={(e) => {
									set({ [key]: e.target.checked });
									setView("form");
								}}
							>
								<span className="grid min-w-0">
									<span className="font-semibold text-ink">
										{ru ? rus : uz}
									</span>
									<span className="type-small text-muted">
										{ru ? hintRu : hint}
									</span>
								</span>
							</Switch>
						))}
					</div>
				</Card>
				<SaveBar
					ru={ru}
					dirty={dirty}
					valid
					saved={save.isSuccess}
					error={need?.[ru ? 1 : 0] ?? save.error}
					onReset={() => {
						setDraft({});
						save.reset();
					}}
				/>
				{need && canOpen(need[2], store.permissions) && (
					<Link
						to={`/${need[2]}`}
						className={cn(
							buttonVariants({ variant: "secondary" }),
							"min-h-(--size-tap) justify-self-start no-underline",
						)}
					>
						{extra[need[2] as keyof typeof extra]?.[ru ? 1 : 0] ??
							(ru ? "Товары" : "Mahsulotlar")}
					</Link>
				)}
			</fieldset>
			<Preview
				products={products}
				name={store.name}
				logo={front.logo}
				values={values}
				view={view}
				onView={setView}
				ru={ru}
			/>
		</form>
	);
}

function LayoutIcon({ list }: { list: boolean }) {
	return (
		<svg
			width="40"
			height="40"
			viewBox="0 0 40 40"
			aria-hidden="true"
			fill="currentColor"
			className="shrink-0 text-muted group-aria-pressed:text-link"
		>
			{[3, 22].map((y) => (
				<g key={y}>
					<rect x="3" y={y} width="15" height="15" rx="4" />
					{list ? (
						<rect x="22" y={y + 4.5} width="15" height="6" rx="3" />
					) : (
						<rect x="22" y={y} width="15" height="15" rx="4" />
					)}
				</g>
			))}
		</svg>
	);
}

type Shown = {
	id: string;
	name: string;
	price?: Money | null;
	image_url?: string;
};
/** Samples for a store without published products. */
const samples = ["12500000", "8900000", "24000000", "5600000"];
function usePreviewProducts(store: Store, ru: boolean): Shown[] {
	const query = useQuery({
		queryKey: ["preview-products", store.store_id],
		enabled: !!store.permissions?.includes("catalog.read"),
		queryFn: ({ signal }) =>
			request<{ items?: Shown[] }>(
				`stores/${encodeURIComponent(store.store_id)}/products?status=published&limit=4`,
				{ signal },
			),
	});
	if (query.data?.items?.length) return query.data.items;
	return samples.map((amount_minor, i) => ({
		id: amount_minor,
		name: `${ru ? "Товар" : "Mahsulot"} ${i + 1}`,
		price: { amount_minor, currency: "UZS" },
	}));
}
function Preview({
	products,
	name,
	logo,
	values,
	view,
	onView,
	ru,
}: {
	products: Shown[];
	name: string;
	logo: string;
	values: Storefront;
	view: "shop" | "form";
	onView: (view: "shop" | "form") => void;
	ru: boolean;
}) {
	const scheme = useDocumentScheme();
	const { borderTop: _, ...theme } = storePreviewStyle(values.color, scheme);
	const { open } = values;
	const list = values.layout === "list";
	const action = !open
		? ru
			? "Магазин закрыт"
			: "Do‘kon yopiq"
		: view === "shop"
			? ru
				? "Открыть корзину"
				: "Savatni ochish"
			: ru
				? "Оформить заказ"
				: "Buyurtma berish";
	return (
		<aside
			aria-label={ru ? "Предпросмотр" : "Oldindan ko‘rish"}
			className="grid min-w-0 justify-items-center gap-4 xl:sticky xl:top-[calc(var(--bar)+1rem)]"
		>
			<div className="flex w-full flex-wrap items-center justify-between gap-3">
				<h2 className="m-0 type-heading text-ink">
					{ru ? "Видит покупатель" : "Xaridor ko‘radi"}
				</h2>
				<div className="flex gap-1">
					{(
						[
							["shop", "Vitrina", "Витрина"],
							["form", "Buyurtma", "Заказ"],
						] as const
					).map(([key, uz, rus]) => (
						<Button
							key={key}
							variant="secondary"
							size="sm"
							aria-pressed={view === key}
							className={cn(
								"rounded-full shadow-none",
								view === key && "border-accent bg-accent-soft text-link",
							)}
							onClick={() => onView(key)}
						>
							{ru ? rus : uz}
						</Button>
					))}
				</div>
			</div>
			<div
				style={theme}
				className="flex h-160 w-full max-w-87 flex-col overflow-hidden rounded-[2.75rem] border-8 border-gray-950 bg-panel shadow-pop dark:border-gray-700"
			>
				<div className="flex items-center gap-3 px-4 pt-5 pb-4">
					<span className="grid size-12 shrink-0 place-items-center overflow-hidden rounded-sm bg-accent font-semibold text-on-accent">
						{logo ? (
							<img
								src={logo}
								alt={name}
								referrerPolicy="no-referrer"
								className="size-full object-cover"
							/>
						) : (
							initials(name)
						)}
					</span>
					<span className="grid min-w-0 flex-1">
						<span className="truncate font-semibold text-ink">{name}</span>
						{values.description && (
							<span className="line-clamp-2 type-caption text-muted">
								{values.description}
							</span>
						)}
					</span>
					<span
						className={cn(
							"shrink-0 rounded-full px-2.5 py-1 type-caption font-semibold",
							open
								? "bg-success-soft text-success"
								: "bg-neutral-soft text-muted",
						)}
					>
						{open ? (ru ? "Открыто" : "Ochiq") : ru ? "Закрыто" : "Yopiq"}
					</span>
				</div>
				<div className="grid min-h-0 flex-1 content-start gap-3.5 overflow-hidden px-4">
					{view === "shop" ? (
						<>
							<span className="flex h-11 items-center gap-2.5 rounded-sm bg-panel-sunken px-3.5 type-small text-muted">
								<Search aria-hidden="true" size={17} />
								{ru ? "Поиск товаров" : "Mahsulot qidirish"}
							</span>
							<div
								className={cn("grid gap-x-3 gap-y-3.5", !list && "grid-cols-2")}
							>
								{products.map((product) => (
									<div
										key={product.id}
										className={cn(
											"grid min-w-0 gap-2",
											list && "grid-cols-[4.5rem_1fr] items-center gap-3",
										)}
									>
										<span
											className={cn(
												"grid place-items-center overflow-hidden rounded-md bg-panel-sunken text-muted",
												list ? "h-18" : "h-31",
											)}
										>
											{product.image_url ? (
												<img
													src={product.image_url}
													alt=""
													referrerPolicy="no-referrer"
													className="size-full object-cover"
												/>
											) : (
												<Package
													aria-hidden="true"
													strokeWidth={1.5}
													size={30}
												/>
											)}
										</span>
										<span className="flex items-center justify-between gap-1.5">
											<span className="grid min-w-0 type-small text-ink">
												<span className="truncate">{product.name}</span>
												<span className="font-semibold whitespace-nowrap tabular-nums">
													{product.price
														? formatMoney(product.price, ru ? "ru" : "uz")
														: "—"}
												</span>
											</span>
											<span
												className={cn(
													"grid size-8 shrink-0 place-items-center rounded-xs",
													open
														? "bg-accent text-on-accent"
														: "bg-disabled text-on-disabled",
												)}
											>
												<Plus aria-hidden="true" size={16} strokeWidth={2.5} />
											</span>
										</span>
									</div>
								))}
							</div>
						</>
					) : (
						<>
							<strong className="type-heading text-ink">
								{ru ? "Оформление заказа" : "Buyurtma berish"}
							</strong>
							{(
								[
									["Ism", "Имя", values.require_name, "text"],
									["Telefon", "Телефон", values.require_phone, "tel"],
								] as const
							).map(([uz, rus, required, type]) => (
								<label key={uz} className={fieldLabel}>
									<span className="text-ink">
										{ru ? rus : uz}{" "}
										{required ? (
											"*"
										) : (
											<span className="font-normal text-muted">
												{ru ? "(необязательно)" : "(ixtiyoriy)"}
											</span>
										)}
									</span>
									<input
										readOnly
										tabIndex={-1}
										type={type}
										disabled={!open}
										className={cn(controlClass, "disabled:bg-disabled")}
									/>
								</label>
							))}
							{values.comment && (
								<label className={fieldLabel}>
									<span className="text-ink">
										{ru ? "Комментарий" : "Izoh"}{" "}
										<span className="font-normal text-muted">
											{ru ? "(необязательно)" : "(ixtiyoriy)"}
										</span>
									</span>
									<textarea
										readOnly
										tabIndex={-1}
										rows={3}
										disabled={!open}
										className={cn(
											controlClass,
											"resize-none disabled:bg-disabled",
										)}
									/>
								</label>
							)}
						</>
					)}
				</div>
				<div className="px-4 pt-3.5 pb-5">
					<span
						className={cn(
							"grid min-h-12 place-items-center rounded-sm font-semibold",
							open
								? "bg-accent text-on-accent"
								: "bg-disabled text-on-disabled",
						)}
					>
						{action}
					</span>
				</div>
			</div>
			<p className="m-0 text-center type-small text-muted">
				{ru
					? "Товары и цены показаны для примера."
					: "Mahsulot va narxlar namuna uchun."}
			</p>
		</aside>
	);
}
