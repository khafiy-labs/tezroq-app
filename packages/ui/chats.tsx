import {
	keepPreviousData,
	useInfiniteQuery,
	useQuery,
} from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
	ArrowDown,
	ChevronLeft,
	CircleAlert,
	ImageOff,
	ImagePlus,
	SendHorizontal,
	X,
} from "lucide-react";
import {
	type ClipboardEvent,
	type FormEvent,
	Fragment,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { canOpen } from "./admin";
import { Button } from "./button";
import { type ChatPhoto, type Message, useThread } from "./chat-sync";
import { cn } from "./cn";
import { ConfirmDialog, imageTypes } from "./components";
import { orderNumber } from "./format";
import { NavIcon } from "./icons";
import { chatPhoto } from "./image-shrink";
import { dateTime, SearchField, Tabs, useSettled } from "./list";
import { useLoading } from "./loader";
import { ChatAccess, states } from "./order-chat";
import { OrderLink } from "./order-detail";
import { ListError } from "./orders";
import { PhotoViewer } from "./photo-viewer";
import { ApiError, request, type Store, sendFile, useOnline } from "./session";
import {
	EmptyState,
	ErrorState,
	LockedNotice,
	Notice,
	OfflineBanner,
	Skeleton,
} from "./states";
import { useBackButton } from "./telegram";
import { SellerQuote } from "./seller-quote";
import { QuestionAction, questionHelp, useSalesState } from "./sales-state";
import { chatEvents, useStoreEvents } from "./store-events";

type Conversation = {
	id: string;
	customer: { id: string | null; name: string };
	order_id: string | null;
	order_number?: number | null;
	status: "open" | "resolved";
	unread: number;
	last_message:
		| (Pick<Message, "text" | "direction" | "status"> & {
				photo: boolean;
		  })
		| null;
	last_message_at: string | null;
	state?: string;
};
type Inbox = {
	items: Conversation[];
	next_cursor: string | null;
	unread_chats: number;
};
type Filter = "open" | "unread" | "resolved" | "all";
/** The text of a message that is not sent yet, for each conversation. */
type Drafts = Map<string, string>;

const say = (ru: boolean, uz: string, rus: string) => (ru ? rus : uz);
const buyer = (name: string, ru: boolean) => name || say(ru, "Mijoz", "Клиент");
const day = (value: string) => dateTime(value).slice(0, 10);
const time = (value: string) => dateTime(value).slice(-5);
// Limits of Telegram in UTF-16 units, as in the API.
const maxText = 4096;
const maxCaption = 1024;

/** Why a message did not go out, or why the API refused it. */
const reasons: Record<string, [string, string]> = {
	BOT_BLOCKED: ["Mijoz botni bloklagan.", "Клиент заблокировал бота."],
	CHAT_BLOCKED: ["Mijoz botni bloklagan.", "Клиент заблокировал бота."],
	CHAT_NOT_STARTED: [
		"Mijoz hali botni ochmagan.",
		"Клиент ещё не открыл бота.",
	],
	BOT_DISCONNECTED: [
		"Do‘kon boti uzilgan. Uni Bot sahifasida qayta ulang.",
		"Бот магазина отключён. Подключите его снова на странице бота.",
	],
	BOT_TOKEN_REVOKED: [
		"Bot kaliti ishlamayapti. Bot sahifasida yangi kalitni qo‘ying.",
		"Ключ бота не работает. Вставьте новый на странице бота.",
	],
	BOT_RATE_LIMITED: [
		"Telegram xabar yuborishni vaqtincha chekladi. Biroz kutib, qayta urining.",
		"Telegram временно ограничил отправку. Подождите и повторите.",
	],
	BOT_REJECTED: [
		"Telegram xabarni qabul qilmadi. Matn yoki rasmni o‘zgartirib, qayta yuboring.",
		"Telegram не принял сообщение. Измените текст или фото и отправьте снова.",
	],
	BOT_UNAVAILABLE: [
		"Telegram javob bermadi. Birozdan keyin qayta urining.",
		"Telegram не ответил. Повторите чуть позже.",
	],
	MEDIA_UNAVAILABLE: [
		"Rasmni hozir yuborib bo‘lmaydi. Keyinroq urining yoki matn yozing.",
		"Фото сейчас не отправить. Повторите позже или напишите текст.",
	],
	CHAT_DISABLED: [
		"Yozishmalar hozir ishlamayapti. Tijoratchi bilan bog‘laning.",
		"Переписка сейчас не работает. Свяжитесь с Tijoratchi.",
	],
	CHAT_QUEUE_FULL: [
		"Oldingi xabarlar hali yuborilmoqda. Biroz kutib, qayta urining.",
		"Прошлые сообщения ещё отправляются. Подождите и повторите.",
	],
	INVALID_IMAGE: [
		"Rasm to‘g‘ri kelmadi. 10 MB gacha JPG yoki PNG tanlang.",
		"Фото не подходит. Выберите JPG или PNG до 10 МБ.",
	],
	UPLOAD_LIMIT: [
		"Juda ko‘p rasm yuklandi. Keyinroq urining.",
		"Загружено слишком много фото. Повторите позже.",
	],
};
function reason(error: unknown, ru: boolean) {
	const e = error instanceof ApiError ? error : new ApiError(500);
	if (e.field === "photo_id")
		return say(
			ru,
			"Rasm muddati tugagan. Uni qayta biriktiring.",
			"Срок фото истёк. Прикрепите его снова.",
		);
	if (e.field === "order_id")
		return say(
			ru,
			"Bu buyurtma shu mijozga tegishli emas. Uni olib tashlang.",
			"Этот заказ не принадлежит клиенту. Уберите его.",
		);
	return (
		reasons[e.code ?? ""]?.[ru ? 1 : 0] ??
		(e.status === 403
			? say(ru, "Bu amalga ruxsatingiz yo‘q.", "У вас нет доступа.")
			: e.status === 0
				? say(
						ru,
						"Javob kelmadi. Internetni tekshirib, qayta urining.",
						"Нет ответа. Проверьте интернет и повторите.",
					)
				: say(ru, "Birozdan keyin qayta urining.", "Повторите чуть позже."))
	);
}

/** The inbox beside the open conversation. A phone shows only one of them. */
export function Chats({
	store,
	ru,
	chat,
	order,
	number,
}: {
	store: Store;
	ru: boolean;
	/** ID of the open conversation, or empty. */
	chat: string;
	/** Order that the member came from, or empty. */
	order: string;
	number?: number;
}) {
	const navigate = useNavigate();
	const root = `stores/${encodeURIComponent(store.store_id)}/chats`;
	const [filter, setFilter] = useState<Filter>("open");
	const [query, setQuery] = useState("");
	const asked = useSettled(query);
	const drafts = useRef<Drafts>(new Map());
	const inbox = useInfiniteQuery({
		queryKey: ["chats", store.store_id, filter, asked],
		initialPageParam: "",
		placeholderData: keepPreviousData,
		queryFn: ({ signal, pageParam }) => {
			const params = new URLSearchParams();
			if (filter === "unread") params.set("unread", "true");
			else if (filter !== "all") params.set("status", filter);
			if (asked) params.set("q", asked);
			if (pageParam) params.set("cursor", pageParam);
			return request<Inbox>(root + (params.size ? "?" + params : ""), {
				signal,
			});
		},
		getNextPageParam: (page) => page.next_cursor,
	});
	const [changes, setChanges] = useState(0);
	const sales = useSalesState(store);
	useStoreEvents(store.store_id, chatEvents, () => {
		void inbox.refetch();
		// A refused token stops the questions without a change of the settings.
		void sales.refetch();
		setChanges((n) => n + 1);
	});
	useLoading(inbox.isPending);
	const open = (id: string) =>
		void navigate({ to: "/messages", search: { chat: id } });
	const close = () => void navigate({ to: "/messages", replace: true });
	useBackButton(!!chat, close);
	// The focus goes back to the row of the closed conversation.
	const previous = useRef(chat);
	const rows = useRef<HTMLUListElement>(null);
	useEffect(() => {
		if (!chat && previous.current)
			rows.current
				?.querySelector<HTMLElement>(
					`[data-chat="${CSS.escape(previous.current)}"]`,
				)
				?.focus();
		previous.current = chat;
	}, [chat]);
	// A chat that moved during the paging can be on two pages.
	const items = [
		...new Map(
			inbox.data?.pages.flatMap((page) => page.items).map((c) => [c.id, c]),
		).values(),
	];
	const unread = inbox.data?.pages[0].unread_chats;
	const help = questionHelp(sales.data);
	const narrowed = !!asked || filter !== "open";
	const link = (help: NonNullable<ReturnType<typeof questionHelp>>) => (
		<QuestionAction
			help={help}
			store={store}
			ru={ru}
			className="flex min-h-(--size-tap) items-center font-semibold text-link"
		/>
	);
	return (
		<section
			className={cn(
				"flex min-w-0 overflow-hidden rounded-md border border-divider bg-panel md:h-[calc(100dvh-var(--bar)-3rem)] md:min-h-96",
				chat &&
					"max-md:-m-4 max-md:h-[calc(100dvh-var(--bar)-var(--tg-safe-top,0px))] max-md:rounded-none max-md:border-0",
			)}
		>
			<div
				className={cn(
					"flex min-w-0 flex-1 flex-col md:max-w-88 md:border-e md:border-divider",
					chat && "max-md:hidden",
				)}
			>
				<Tabs<Filter>
					label={say(ru, "Yozishmalar filtri", "Фильтр переписок")}
					value={filter}
					onChange={setFilter}
					items={[
						{ key: "open", label: say(ru, "Ochiq", "Открытые") },
						{
							key: "unread",
							label: say(ru, "O‘qilmagan", "Непрочитанные"),
							count: unread || undefined,
						},
						{ key: "resolved", label: say(ru, "Yopilgan", "Закрытые") },
						{ key: "all", label: say(ru, "Barchasi", "Все") },
					]}
				/>
				<div className="border-b border-divider p-3">
					<SearchField
						className="sm:w-full"
						label={say(
							ru,
							"Mijoz yoki buyurtma raqami",
							"Клиент или номер заказа",
						)}
						value={query}
						onChange={(text) => setQuery(text.slice(0, 100))}
					/>
				</div>
				{help && (items.length > 0 || narrowed) && (
					<div
						className={cn(
							"grid justify-items-start border-b border-divider px-4 py-3 type-small",
							help.status === "unavailable"
								? "bg-danger-soft text-danger"
								: "bg-panel-sunken text-muted",
						)}
					>
						<strong>{say(ru, ...help.title)}</strong>
						<span>{say(ru, ...help.text)}</span>
						{link(help)}
					</div>
				)}
				{inbox.isError && !items.length ? (
					<ListError
						error={inbox.error}
						ru={ru}
						retry={() => void inbox.refetch()}
					/>
				) : !inbox.isPending && !items.length ? (
					<output className="block">
						{narrowed ? (
							<EmptyState
								icon={<NavIcon name="messages" />}
								title={say(ru, "Yozishma topilmadi", "Переписок не найдено")}
							/>
						) : help ? (
							<EmptyState
								icon={
									help.status === "unavailable" ? (
										<CircleAlert aria-hidden="true" className="text-danger" />
									) : (
										<NavIcon name="messages" />
									)
								}
								title={say(ru, ...help.title)}
								text={say(ru, ...help.text)}
								action={link(help)}
							/>
						) : (
							!sales.isPending && (
								<EmptyState
									icon={<NavIcon name="messages" />}
									title={say(ru, "Hali xabar yo‘q", "Сообщений пока нет")}
									text={say(
										ru,
										"Mijoz do‘kon botiga yozganda xabar shu yerda ko‘rinadi. Do‘kon botini mijozlarga yuboring. Birinchi bo‘lib yozish uchun buyurtmani oching.",
										"Здесь появятся сообщения клиентов из бота магазина. Отправьте клиентам бота магазина. Чтобы написать первым, откройте заказ.",
									)}
									action={
										canOpen("bot", store.permissions) && (
											<Link
												to="/bot"
												className="flex min-h-(--size-tap) items-center font-semibold text-link"
											>
												{say(ru, "Botni ochish", "Открыть бота")}
											</Link>
										)
									}
								/>
							)
						)}
					</output>
				) : (
					<div className="min-h-0 flex-1 md:overflow-y-auto">
						{inbox.isError && (
							<p role="alert" className="m-0 px-4 py-2 type-small text-danger">
								{say(ru, "Ro‘yxat yangilanmadi.", "Список не обновился.")}
							</p>
						)}
						<ul
							ref={rows}
							aria-busy={inbox.isFetching}
							className={cn(
								"m-0 list-none p-0 transition-opacity",
								inbox.isPlaceholderData && "opacity-60",
							)}
						>
							{items.map((item) => (
								<Row
									key={item.id}
									item={item}
									ru={ru}
									current={item.id === chat}
									open={() => open(item.id)}
								/>
							))}
						</ul>
						{inbox.hasNextPage && (
							<div className="p-3">
								<Button
									variant="secondary"
									size="block"
									disabled={inbox.isFetchingNextPage}
									onClick={() => void inbox.fetchNextPage()}
								>
									{say(ru, "Yana ko‘rsatish", "Показать ещё")}
								</Button>
							</div>
						)}
					</div>
				)}
			</div>
			<div
				className={cn(
					"min-w-0 flex-1",
					chat ? "flex flex-col" : "max-md:hidden",
				)}
			>
				{chat ? (
					<Thread
						key={chat}
						store={store}
						root={root}
						id={chat}
						order={order}
						number={number}
						ru={ru}
						changes={changes}
						drafts={drafts.current}
						close={close}
						refresh={() => void inbox.refetch()}
					/>
				) : (
					<div className="grid h-full place-items-center">
						<EmptyState
							icon={<NavIcon name="messages" />}
							title={say(ru, "Yozishmani tanlang", "Выберите переписку")}
						/>
					</div>
				)}
			</div>
		</section>
	);
}

function Row({
	item,
	ru,
	current,
	open,
}: {
	item: Conversation;
	ru: boolean;
	current: boolean;
	open: () => void;
}) {
	const last = item.last_message;
	const when = item.last_message_at;
	const stuck = last?.status === "failed" || last?.status === "uncertain";
	return (
		<li className="border-b border-divider">
			<button
				type="button"
				data-chat={item.id}
				aria-current={current || undefined}
				className="grid w-full cursor-pointer gap-1 px-4 py-3 text-start hover:bg-panel-sunken focus-visible:-outline-offset-2 aria-[current]:bg-accent-soft"
				onClick={open}
			>
				<span className="flex items-baseline gap-2">
					<span
						className={cn(
							"min-w-0 flex-1 truncate text-ink",
							item.unread ? "font-bold" : "font-semibold",
						)}
					>
						{buyer(item.customer.name, ru)}
					</span>
					{when && (
						<time
							dateTime={when}
							className="shrink-0 type-caption text-muted tabular-nums"
						>
							{day(when) === day(new Date().toISOString())
								? time(when)
								: day(when)}
						</time>
					)}
				</span>
				<span className="flex items-center gap-2">
					<span
						className={cn(
							"min-w-0 flex-1 truncate type-small",
							item.unread ? "text-ink" : "text-muted",
						)}
					>
						{last?.direction === "out" && say(ru, "Siz: ", "Вы: ")}
						{last?.photo && say(ru, "Rasm ", "Фото ")}
						{last?.text}
					</span>
					{stuck && (
						<span className="shrink-0 text-danger">
							<CircleAlert aria-hidden="true" size={16} />
							<span className="sr-only">
								{say(ru, "Xabar yuborilmagan", "Сообщение не отправлено")}
							</span>
						</span>
					)}
					{item.order_id && (
						<span className="shrink-0 rounded-xs bg-neutral-soft px-1.5 py-0.5 type-caption text-muted tabular-nums">
							{orderNumber(item.order_number, item.order_id)}
						</span>
					)}
					{item.unread > 0 && (
						<span className="min-w-5 shrink-0 rounded-full bg-accent px-1.5 text-center type-caption text-on-accent tabular-nums">
							{item.unread}
							<span className="sr-only">
								{say(ru, " o‘qilmagan", " непрочитанных")}
							</span>
						</span>
					)}
				</span>
			</button>
		</li>
	);
}

/** True while the member can see this tab. */
function useVisible() {
	const [visible, setVisible] = useState(
		() => document.visibilityState === "visible",
	);
	useEffect(() => {
		const change = () => setVisible(document.visibilityState === "visible");
		document.addEventListener("visibilitychange", change);
		return () => document.removeEventListener("visibilitychange", change);
	}, []);
	return visible;
}

function Thread({
	store,
	root,
	id,
	order,
	number,
	ru,
	changes,
	drafts,
	close,
	refresh,
}: {
	store: Store;
	root: string;
	id: string;
	order: string;
	number?: number;
	ru: boolean;
	/** Grows with each signal of the store. */
	changes: number;
	drafts: Drafts;
	close: () => void;
	refresh: () => void;
}) {
	const path = `${root}/${encodeURIComponent(id)}`;
	const permissions = store.permissions ?? [];
	const writable = permissions.includes("chat.write");
	const online = useOnline();
	const head = useQuery({
		queryKey: ["chat", path],
		queryFn: ({ signal }) => request<Conversation>(path, { signal }),
	});
	const thread = useThread(path);
	const { items, sync } = thread;
	const quoteAccess =
		writable &&
		permissions.includes("order.create") &&
		!!items?.some((m) => m.inquiry_cart && !m.order_id);
	const sales = useSalesState(store, quoteAccess);
	const { refetch } = head;
	const seen = useRef(changes);
	useEffect(() => {
		if (seen.current === changes) return;
		seen.current = changes;
		void sync();
		void refetch();
	}, [changes, sync, refetch]);

	const box = useRef<HTMLElement>(null);
	const [bottom, setBottom] = useState(true);
	const place = useRef({ first: "", last: "", height: 0, bottom: true });
	const first = items?.[0]?.seq ?? "";
	const last = items?.at(-1)?.seq ?? "";
	// Older messages must not move the text that the member reads.
	useLayoutEffect(() => {
		const node = box.current;
		const old = place.current;
		if (!node || !last) return;
		if (!old.last || old.bottom) node.scrollTop = node.scrollHeight;
		else if (Number(first) < Number(old.first))
			node.scrollTop += node.scrollHeight - old.height;
		place.current = { ...old, first, last, height: node.scrollHeight };
	});
	function scrolled() {
		const node = box.current;
		if (!node) return;
		const near = node.scrollHeight - node.scrollTop - node.clientHeight < 80;
		place.current.bottom = near;
		setBottom(near);
		if (node.scrollTop < 120 && !thread.pagingFailed) void thread.loadOlder();
	}
	function toBottom() {
		place.current.bottom = true;
		setBottom(true);
		if (box.current) box.current.scrollTop = box.current.scrollHeight;
	}

	// Only messages that were on the screen become read.
	const visible = useVisible();
	const marked = useRef(0);
	const waiting = !!items?.some(
		(m) => m.direction === "in" && Number(m.seq) > marked.current,
	);
	const unread = head.data?.unread;
	useEffect(() => {
		if (!visible || !bottom || !waiting || !unread) return;
		const seq = Number(last);
		const before = marked.current;
		marked.current = seq;
		request(path + "/read", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ seq: last }),
		}).then(
			() => {
				refresh();
				void refetch();
			},
			() => {
				// The next message or signal tries again.
				marked.current = Math.min(marked.current, before);
			},
		);
	}, [visible, bottom, waiting, unread, last, path, refresh, refetch]);

	const [saving, setSaving] = useState(false);
	const [failure, setFailure] = useState("");
	const [doubtful, setDoubtful] = useState<Message>();
	const [retrying, setRetrying] = useState("");
	async function resolve(status: Conversation["status"]) {
		setSaving(true);
		setFailure("");
		try {
			await request(path, {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ status }),
			});
			await refetch();
			refresh();
		} catch (e) {
			setFailure(reason(e, ru));
		} finally {
			setSaving(false);
		}
	}
	async function retry(message: Message, confirmed: boolean) {
		if (retrying) return;
		setRetrying(message.id);
		setFailure("");
		try {
			await request(
				`${path}/messages/${encodeURIComponent(message.id)}/retry`,
				{
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(confirmed ? { confirm_duplicate: true } : {}),
				},
			);
		} catch (e) {
			// Another member was faster. The next read shows the result.
			if (!(e instanceof ApiError && e.code === "ALREADY_SENT"))
				setFailure(reason(e, ru));
		} finally {
			setDoubtful(undefined);
			setRetrying("");
			void sync();
			void refetch();
		}
	}

	const title = useRef<HTMLHeadingElement>(null);
	useEffect(() => title.current?.focus({ preventScroll: true }), []);
	const [viewed, setViewed] = useState("");
	const error = thread.error ?? head.error;
	const gone = error instanceof ApiError && error.status === 404;
	const state = head.data?.state ?? "linked";
	const unreachable = state !== "linked" ? states[state] : undefined;
	const customer = buyer(head.data?.customer.name ?? "", ru);
	const topic =
		order || items?.filter((m) => m.direction === "in").at(-1)?.order_id || "";
	const orders = permissions.includes("order.read")
		? `stores/${encodeURIComponent(store.store_id)}/orders`
		: "";
	const numberOf = (id: string) =>
		id === order && number
			? number
			: [...(items ?? []), ...(head.data ? [head.data] : [])].find(
					(m) => m.order_id === id && m.order_number,
				)?.order_number;
	const link = (id: string) =>
		orders ? (
			<ChatAccess value={false}>
				<OrderLink
					path={orders}
					id={id}
					number={numberOf(id)}
					ru={ru}
					editable={permissions.includes("order.update")}
					payable={permissions.includes("finance.record")}
				/>
			</ChatAccess>
		) : (
			orderNumber(numberOf(id), id)
		);
	return (
		<>
			<header className="flex items-center gap-2 border-b border-divider px-3 py-2 md:px-4">
				<Button
					variant="ghost"
					className="size-(--size-tap) shrink-0 p-0 text-ink md:hidden"
					onClick={close}
				>
					<ChevronLeft aria-hidden="true" size={22} />
					<span className="sr-only">
						{say(ru, "Yozishmalar ro‘yxati", "Список переписок")}
					</span>
				</Button>
				<div className="min-w-0 flex-1">
					<h2
						ref={title}
						tabIndex={-1}
						className="m-0 truncate type-body-strong text-ink outline-none"
					>
						{head.data ? customer : <Skeleton className="my-1 w-32" />}
					</h2>
					{topic && (
						<span className="block type-small text-muted">
							{say(ru, "Buyurtma ", "Заказ ")}
							{link(topic)}
						</span>
					)}
				</div>
				{writable && head.data && (
					<Button
						variant="secondary"
						size="sm"
						className="max-md:min-h-(--size-tap)"
						disabled={saving}
						onClick={() =>
							void resolve(head.data.status === "open" ? "resolved" : "open")
						}
					>
						{head.data.status === "open"
							? say(ru, "Yopish", "Закрыть")
							: say(ru, "Qayta ochish", "Открыть снова")}
					</Button>
				)}
			</header>
			{!online && (
				<OfflineBanner>
					{say(
						ru,
						"Internet yo‘q. Aloqa tiklanganda xabarlar yangilanadi.",
						"Нет интернета. Сообщения обновятся после подключения.",
					)}
				</OfflineBanner>
			)}
			{failure && (
				<p
					role="alert"
					className="m-0 border-b border-divider px-4 py-2 type-small text-danger"
				>
					{failure}
				</p>
			)}
			{error && (gone || !items) ? (
				<div className="flex-1">
					{gone ? (
						<EmptyState
							title={say(ru, "Yozishma topilmadi", "Переписка не найдена")}
							action={
								<Button variant="secondary" size="sm" onClick={close}>
									{say(ru, "Ro‘yxatga qaytish", "К списку")}
								</Button>
							}
						/>
					) : (
						<ErrorState
							title={
								error instanceof ApiError && error.status === 403
									? say(ru, "Ruxsat yo‘q", "Нет доступа")
									: say(ru, "Xabarlar yuklanmadi", "Сообщения не загрузились")
							}
							retry={say(ru, "Qayta urinish", "Повторить")}
							onRetry={() => {
								void sync();
								void refetch();
							}}
						/>
					)}
				</div>
			) : (
				<>
					<div className="relative min-h-0 flex-1">
						<section
							ref={box}
							onScroll={scrolled}
							aria-label={say(ru, "Xabarlar", "Сообщения")}
							// biome-ignore lint/a11y/noNoninteractiveTabindex: the keyboard scrolls the messages
							tabIndex={0}
							className="flex h-full flex-col gap-2 overflow-y-auto overscroll-contain bg-canvas [overflow-anchor:none] px-3 py-4 focus-visible:-outline-offset-2 md:px-4"
						>
							{thread.older && (
								<div className="text-center">
									{thread.pagingFailed && (
										<p role="alert" className="m-0 mb-1 type-small text-danger">
											{say(
												ru,
												"Oldingi xabarlar yuklanmadi.",
												"Прошлые сообщения не загрузились.",
											)}
										</p>
									)}
									<Button
										variant="ghost"
										size="sm"
										disabled={thread.paging}
										onClick={() => void thread.loadOlder()}
									>
										{thread.paging
											? say(ru, "Yuklanmoqda…", "Загрузка…")
											: say(ru, "Oldingi xabarlar", "Прошлые сообщения")}
									</Button>
								</div>
							)}
							{!items ? (
								<output className="grid gap-3">
									<span className="sr-only">
										{say(ru, "Yuklanmoqda…", "Загрузка…")}
									</span>
									<Skeleton className="h-12 w-2/3 rounded-md" />
									<Skeleton className="h-12 w-1/2 justify-self-end rounded-md" />
									<Skeleton className="h-12 w-3/5 rounded-md" />
								</output>
							) : !items.length ? (
								<p className="m-auto text-center text-muted">
									{say(
										ru,
										"Hali xabar yo‘q. Mijozga birinchi xabarni yozing.",
										"Сообщений пока нет. Напишите клиенту первым.",
									)}
								</p>
							) : (
								<div role="log" className="mt-auto flex flex-col gap-2">
									{items.map((message, i) => (
										<Fragment key={message.id}>
											{(!i ||
												day(items[i - 1].created_at) !==
													day(message.created_at)) && (
												<span className="self-center rounded-full bg-neutral-soft px-2.5 py-0.5 type-caption text-muted tabular-nums">
													{day(message.created_at)}
												</span>
											)}
											<Bubble
												message={message}
												quoted={items.find((m) => m.id === message.reply_to)}
												path={path}
												ru={ru}
												link={link}
												show={setViewed}
												busy={!!retrying}
												retry={
													writable
														? () =>
																message.status === "uncertain"
																	? setDoubtful(message)
																	: void retry(message, false)
														: undefined
												}
											/>
											{quoteAccess &&
												sales.data?.accepts.offers &&
												message.inquiry_cart &&
												!message.order_id && (
													<SellerQuote
														store={store}
														message={message}
														ru={ru}
														conversation={id}
													/>
												)}
										</Fragment>
									))}
								</div>
							)}
						</section>
						{!bottom && (
							<Button
								variant="secondary"
								size="sm"
								className="absolute end-4 bottom-3 max-md:min-h-(--size-tap)"
								onClick={toBottom}
							>
								<ArrowDown aria-hidden="true" size={16} />
								{waiting && unread
									? say(ru, "Yangi xabarlar", "Новые сообщения")
									: say(ru, "Oxiriga", "В конец")}
							</Button>
						)}
					</div>
					{error !== undefined && error !== null && (
						<p
							role="alert"
							className="m-0 flex flex-wrap items-center gap-x-3 border-t border-divider px-4 py-2 type-small text-danger"
						>
							{say(ru, "Xabarlar yangilanmadi.", "Сообщения не обновились.")}
							<button
								type="button"
								className="cursor-pointer font-semibold text-link underline"
								onClick={() => {
									void sync();
									void refetch();
								}}
							>
								{say(ru, "Qayta urinish", "Повторить")}
							</button>
						</p>
					)}
					{unreachable && (
						<div className="border-t border-divider p-3">
							<Notice tone="warning" title={unreachable[ru ? 1 : 0]}>
								<p className="m-0 type-small">{unreachable[ru ? 3 : 2]}</p>
							</Notice>
						</div>
					)}
					{!writable ? (
						<div className="border-t border-divider p-3">
							<LockedNotice>
								{say(
									ru,
									"Mijozga yozish uchun ruxsatingiz yo‘q.",
									"У вас нет права писать клиентам.",
								)}
							</LockedNotice>
						</div>
					) : (
						!unreachable && (
							<Composer
								path={path}
								topic={topic}
								label={topic && orderNumber(numberOf(topic), topic)}
								ru={ru}
								text={drafts.get(id) ?? ""}
								keep={(text) => drafts.set(id, text)}
								sent={(message) => {
									place.current.bottom = true;
									setBottom(true);
									thread.add(message);
									refresh();
								}}
								refused={() => void refetch()}
							/>
						)
					)}
				</>
			)}
			{viewed && (
				<PhotoViewer
					photos={[viewed]}
					start={0}
					name={customer}
					ru={ru}
					onClose={() => setViewed("")}
				/>
			)}
			{doubtful && (
				<ConfirmDialog
					title={say(ru, "Xabar qayta yuborilsinmi?", "Отправить ещё раз?")}
					text={say(
						ru,
						"Telegram javob bermadi, shuning uchun xabar mijozga yetgan bo‘lishi mumkin. Qayta yuborsangiz, mijoz uni ikki marta olishi mumkin.",
						"Telegram не ответил, поэтому сообщение могло дойти. При повторной отправке клиент может получить его дважды.",
					)}
					busy={!!retrying}
					cancel={say(ru, "Yopish", "Закрыть")}
					confirm={say(ru, "Baribir yuborish", "Всё равно отправить")}
					onCancel={() => setDoubtful(undefined)}
					onConfirm={() => void retry(doubtful, true)}
				/>
			)}
		</>
	);
}

function Bubble({
	message,
	quoted,
	path,
	ru,
	link,
	show,
	busy,
	retry,
}: {
	message: Message;
	/** The answered message, when it is loaded. */
	quoted?: Message;
	path: string;
	ru: boolean;
	link: (order: string) => React.ReactNode;
	/** Opens the address of a photo on the full screen. */
	show: (url: string) => void;
	busy: boolean;
	/** Missing when the member cannot write. */
	retry?: () => void;
}) {
	const out = message.direction === "out";
	const { status } = message;
	const why = reasons[message.error]?.[ru ? 1 : 0] ?? "";
	// "sent" means only that the Telegram API took the message.
	const delivery = {
		received: "",
		pending: say(ru, "Yuborilmoqda", "Отправляется"),
		retry:
			say(ru, "Yuborilmadi, qayta uriniladi", "Не отправлено, будет повтор") +
			(message.next_attempt_at ? " " + time(message.next_attempt_at) : ""),
		sent: say(ru, "Telegram qabul qildi", "Принято Telegram"),
		failed: say(ru, "Yuborilmadi. ", "Не отправлено. ") + why,
		uncertain: say(
			ru,
			"Yuborilgani noma’lum: Telegram javob bermadi",
			"Неизвестно, отправлено ли: Telegram не ответил",
		),
	}[status];
	return (
		<article
			data-status={status}
			className={cn(
				"grid max-w-[85%] gap-1 rounded-md border px-3 py-2 [overflow-wrap:anywhere] md:max-w-[70%]",
				out
					? "self-end rounded-ee-xs border-transparent bg-accent-soft"
					: "self-start rounded-es-xs border-divider bg-panel",
			)}
		>
			<span className="sr-only">
				{out ? say(ru, "Do‘kon:", "Магазин:") : say(ru, "Mijoz:", "Клиент:")}
			</span>
			{message.automatic && (
				<span className="type-caption text-muted">
					{say(ru, "Avtomatik xabar", "Автоматическое сообщение")}
				</span>
			)}
			{quoted && (
				<span className="line-clamp-2 border-s-2 border-border ps-2 type-small text-muted">
					{quoted.text || say(ru, "Rasm", "Фото")}
				</span>
			)}
			{message.photo && (
				<Photo photo={message.photo} path={path} ru={ru} show={show} />
			)}
			{message.inquiry_cart && (
				<div className="grid gap-1 rounded-md bg-panel-sunken p-2 type-small">
					<strong>
						{say(ru, "Mahsulotlar haqida savol", "Вопрос о товарах")}
					</strong>
					{message.requested_date && (
						<span>
							{say(ru, "Mijozga kerak bo‘lgan kun", "Выбранный день")}:{" "}
							{message.requested_date.split("-").reverse().join(".")}
						</span>
					)}
					{message.inquiry_cart.map((l) => (
						<span key={l.variant_id}>
							{l.name}
							{l.options?.length
								? ` (${l.options.filter((_, i) => i % 2 === 1).join(", ")})`
								: ""}{" "}
							× {l.quantity}
						</span>
					))}
				</div>
			)}
			{message.text && (
				<p className="m-0 whitespace-pre-wrap text-ink">{message.text}</p>
			)}
			<span className="flex flex-wrap items-center gap-x-2 type-caption text-muted">
				{message.order_id && (
					<span className="tabular-nums">{link(message.order_id)}</span>
				)}
				<time dateTime={message.created_at} className="tabular-nums">
					{time(message.created_at)}
				</time>
				{delivery && (
					<span
						className={cn(
							status === "failed" && "text-danger",
							(status === "uncertain" || status === "retry") && "text-warning",
						)}
					>
						{delivery}
					</span>
				)}
			</span>
			{(status === "failed" || status === "uncertain") && retry && (
				<Button
					variant="secondary"
					size="sm"
					className="justify-self-start max-md:min-h-(--size-tap)"
					disabled={busy}
					onClick={retry}
				>
					{say(ru, "Qayta yuborish", "Отправить снова")}
				</Button>
			)}
		</article>
	);
}

type Links = { url: string; preview_url: string };
/** The addresses work for two minutes, so each photo asks for them when it is near the screen. */
function Photo({
	photo,
	path,
	ru,
	show,
}: {
	photo: ChatPhoto;
	path: string;
	ru: boolean;
	show: (url: string) => void;
}) {
	const address = `${path}/photos/${encodeURIComponent(photo.id)}`;
	const frame = useRef<HTMLSpanElement>(null);
	const [near, setNear] = useState(false);
	const [broken, setBroken] = useState(0);
	const ready = photo.status === "ready";
	useEffect(() => {
		const node = frame.current;
		if (!node || !ready) return;
		const observer = new IntersectionObserver(
			(entries) => {
				if (!entries.some((entry) => entry.isIntersecting)) return;
				setNear(true);
				observer.disconnect();
			},
			{ rootMargin: "300px" },
		);
		observer.observe(node);
		return () => observer.disconnect();
	}, [ready]);
	const links = useQuery({
		queryKey: ["chat-photo", address],
		enabled: near && ready,
		staleTime: Number.POSITIVE_INFINITY,
		queryFn: ({ signal }) => request<Links>(address, { signal }),
	});
	const [opening, setOpening] = useState(false);
	async function open() {
		setOpening(true);
		const { data } = await links.refetch();
		setOpening(false);
		if (data) show(data.url);
	}
	const failed =
		photo.status === "failed" || links.isError || (broken > 1 && !opening);
	const label = say(ru, "Rasm", "Фото");
	return (
		<span
			ref={frame}
			// The place of the photo is known before it loads, so the chat does not jump.
			style={{
				aspectRatio:
					photo.width && photo.height
						? `${photo.width} / ${photo.height}`
						: "4 / 3",
			}}
			className="relative block max-h-80 min-h-24 w-60 max-w-full overflow-hidden rounded-sm bg-panel-sunken"
		>
			{failed ? (
				<span className="absolute inset-0 grid place-content-center justify-items-center gap-1 p-2 text-center type-small text-muted">
					<ImageOff aria-hidden="true" size={20} />
					{say(ru, "Rasm ochilmadi", "Фото недоступно")}
					{ready && (
						<button
							type="button"
							className="cursor-pointer font-semibold text-link underline"
							onClick={() => {
								setBroken(0);
								void links.refetch();
							}}
						>
							{say(ru, "Qayta urinish", "Повторить")}
						</button>
					)}
				</span>
			) : links.data ? (
				<button
					type="button"
					disabled={opening}
					aria-label={say(ru, "Rasmni kattalashtirish", "Увеличить фото")}
					className="absolute inset-0 cursor-zoom-in focus-visible:-outline-offset-2"
					onClick={() => void open()}
				>
					<img
						src={links.data.preview_url}
						alt={label}
						referrerPolicy="no-referrer"
						className="size-full object-contain"
						onError={() => {
							// The address can be too old. One new address is enough to know.
							setBroken((n) => n + 1);
							if (!broken) void links.refetch();
						}}
					/>
				</button>
			) : (
				<span className="absolute inset-0 grid place-content-center type-small text-muted">
					{say(ru, "Rasm yuklanmoqda…", "Фото загружается…")}
				</span>
			)}
		</span>
	);
}

type Attachment = {
	file: File;
	preview: string;
	percent: number;
	id?: string;
	error?: string;
};
function Composer({
	path,
	topic,
	label,
	ru,
	text: kept,
	keep,
	sent,
	refused,
}: {
	path: string;
	/** Order that the next message is about, or empty. */
	topic: string;
	/** The number of this order as text. */
	label: string;
	ru: boolean;
	text: string;
	keep: (text: string) => void;
	sent: (message: Message) => void;
	/** The API refused the message, so the state of the chat can be old. */
	refused: () => void;
}) {
	const [text, setText] = useState(kept);
	const [photo, setPhoto] = useState<Attachment>();
	const [general, setGeneral] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const field = useRef<HTMLTextAreaElement>(null);
	const picker = useRef<HTMLInputElement>(null);
	const upload = useRef<AbortController>(undefined);
	const preview = useRef("");
	// A retry after a lost answer repeats the key, so the message goes out once.
	const attempt = useRef({ body: "", key: "" });
	useEffect(
		() => () => {
			upload.current?.abort();
			URL.revokeObjectURL(preview.current);
		},
		[],
	);
	function write(next: string) {
		setText(next);
		keep(next);
	}
	function detach() {
		upload.current?.abort();
		URL.revokeObjectURL(preview.current);
		preview.current = "";
		setPhoto(undefined);
	}
	async function attach(file: File) {
		detach();
		setError("");
		if (!imageTypes.includes(file.type)) {
			setError(reason(new ApiError(422, "INVALID_IMAGE"), ru));
			return;
		}
		const control = new AbortController();
		upload.current = control;
		preview.current = URL.createObjectURL(file);
		const start = { file, preview: preview.current, percent: 0 };
		const change = (part: Partial<Attachment>) => {
			if (!control.signal.aborted) setPhoto({ ...start, ...part });
		};
		change({});
		try {
			const ready = await chatPhoto(file);
			const { id } = await sendFile<ChatPhoto>(
				path + "/photos",
				ready,
				control.signal,
				(percent) => change({ percent }),
			);
			change({ id, percent: 100 });
		} catch (e) {
			change({ error: reason(e, ru) });
		}
	}
	const order = topic && general !== topic ? topic : "";
	const limit = photo ? maxCaption : maxText;
	const body = text.trim();
	const long = body.length > limit;
	const ready = !busy && !long && (photo ? !!photo.id : !!body);
	async function send(e?: FormEvent) {
		e?.preventDefault();
		if (!ready) return;
		const draft = JSON.stringify({
			text: body,
			photo_id: photo?.id,
			order_id: order || undefined,
		});
		if (attempt.current.body !== draft)
			attempt.current = { body: draft, key: crypto.randomUUID() };
		setBusy(true);
		setError("");
		try {
			const message = await request<Message>(path + "/messages", {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"Idempotency-Key": attempt.current.key,
				},
				body: draft,
			});
			attempt.current = { body: "", key: "" };
			write("");
			detach();
			sent(message);
		} catch (e) {
			const lost = e instanceof ApiError && e.status === 0;
			// Without an answer, the message can be on the server already.
			setError(
				(lost
					? ""
					: say(ru, "Xabar yuborilmadi. ", "Сообщение не отправлено. ")) +
					reason(e, ru),
			);
			refused();
		} finally {
			setBusy(false);
			field.current?.focus();
		}
	}
	return (
		<form
			className="grid gap-2 border-t border-divider bg-panel p-3 pb-[max(0.75rem,env(safe-area-inset-bottom),var(--tg-safe-bottom,0px))]"
			onSubmit={(e) => void send(e)}
		>
			{error && (
				<p role="alert" className="m-0 type-small text-danger">
					{error}
				</p>
			)}
			{order && (
				<span className="flex w-fit items-center gap-1 rounded-xs bg-neutral-soft ps-2 type-small text-muted">
					{say(ru, "Buyurtma ", "Заказ ")}
					{label}
					<button
						type="button"
						className="grid size-8 cursor-pointer place-items-center text-muted hover:text-ink"
						aria-label={say(
							ru,
							"Buyurtmasiz yozish",
							"Написать без привязки к заказу",
						)}
						onClick={() => setGeneral(topic)}
					>
						<X aria-hidden="true" size={14} />
					</button>
				</span>
			)}
			{photo && (
				<div className="flex items-center gap-3">
					<img
						src={photo.preview}
						alt={say(ru, "Biriktirilgan rasm", "Прикреплённое фото")}
						className="size-14 shrink-0 rounded-sm bg-panel-sunken object-cover"
					/>
					<span
						role={photo.error ? "alert" : "status"}
						className={cn(
							"min-w-0 flex-1 type-small",
							photo.error ? "text-danger" : "text-muted",
						)}
					>
						{photo.error ??
							(photo.id
								? say(ru, "Rasm tayyor", "Фото готово")
								: say(ru, "Rasm yuklanmoqda… ", "Фото загружается… ") +
									photo.percent +
									"%")}
					</span>
					{photo.error && (
						<Button
							variant="secondary"
							size="sm"
							onClick={() => void attach(photo.file)}
						>
							{say(ru, "Qayta urinish", "Повторить")}
						</Button>
					)}
					<Button
						variant="ghost"
						className="size-(--size-tap) shrink-0 p-0 text-ink"
						disabled={busy}
						aria-label={say(ru, "Rasmni olib tashlash", "Убрать фото")}
						onClick={detach}
					>
						<X aria-hidden="true" size={18} />
					</Button>
				</div>
			)}
			<div className="flex items-end gap-2">
				<input
					ref={picker}
					type="file"
					hidden
					accept={imageTypes.join(",")}
					onChange={(e) => {
						const file = e.target.files?.[0];
						e.target.value = "";
						if (file) void attach(file);
					}}
				/>
				<Button
					variant="secondary"
					className="size-11 shrink-0 p-0"
					disabled={busy}
					aria-label={say(ru, "Rasm biriktirish", "Прикрепить фото")}
					onClick={() => picker.current?.click()}
				>
					<ImagePlus aria-hidden="true" size={20} />
				</Button>
				<textarea
					ref={field}
					rows={1}
					aria-label={say(ru, "Xabar matni", "Текст сообщения")}
					placeholder={say(ru, "Xabar yozing", "Напишите сообщение")}
					aria-invalid={long || undefined}
					readOnly={busy}
					value={text}
					className="field-sizing-content max-h-36 min-h-11 min-w-0 flex-1 resize-none rounded-sm border border-border bg-panel px-3 py-2.5 text-base text-ink md:text-[15px]"
					onChange={(e) => write(e.target.value)}
					onPaste={(e: ClipboardEvent) => {
						const file = [...e.clipboardData.files].find((f) =>
							f.type.startsWith("image/"),
						);
						if (!file || busy) return;
						e.preventDefault();
						void attach(file);
					}}
					onKeyDown={(e) => {
						// The keyboard of a phone has no Shift+Enter, so Enter stays a new line there.
						if (
							e.key !== "Enter" ||
							e.shiftKey ||
							e.nativeEvent.isComposing ||
							matchMedia("(pointer: coarse)").matches
						)
							return;
						e.preventDefault();
						void send();
					}}
				/>
				<Button
					type="submit"
					className="size-11 shrink-0 p-0"
					disabled={!ready}
					aria-label={say(ru, "Yuborish", "Отправить")}
				>
					<SendHorizontal aria-hidden="true" size={20} />
				</Button>
			</div>
			{body.length > limit * 0.9 && (
				<span
					className={cn(
						"justify-self-end type-caption tabular-nums",
						long ? "text-danger" : "text-muted",
					)}
				>
					{body.length} / {limit}
				</span>
			)}
		</form>
	);
}
