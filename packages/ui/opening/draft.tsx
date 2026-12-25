// The typed values of the flow. The server keeps them, and the browser storage never does.
import { useBlocker } from "@tanstack/react-router";
import { CircleAlert, CircleCheck, CloudOff, LoaderCircle } from "lucide-react";
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useState,
	useSyncExternalStore,
} from "react";
import { Button } from "../button";
import { cn } from "../cn";
import { ConfirmDialog } from "../components";
import { mayLeave, useLeaveQuestion } from "../leave";
import { ApiError, request, signOut, useOnline } from "../session";
import { useClosingConfirmation } from "../telegram";
import { type Answers, type StepKey, stepKeys } from "./state";

/** Fields of contracts/openapi/setup.yaml. An absent field is not touched. */
export type StoreDraft = Answers & {
	name?: string;
	address?: string;
	/** Media ID of the new logo. Empty when the owner removed the logo. */
	logo_media?: string;
};
export type ProductDraft = {
	request_key?: string;
	product_id?: string;
	name?: string;
	category?: string;
	unit?: string;
	price?: string;
	stock?: string;
	warehouse?: string;
	description?: string;
	sku?: string;
	barcode?: string;
	/** Media IDs. */
	images?: string[];
	characteristics?: { name: string; value: string }[];
	extras?: { name: string; price: string; per_line: boolean }[];
	variants?: {
		on: boolean;
		attributes: { key: string; name: string; values: string[] }[];
		edits: Record<
			string,
			{
				off?: boolean;
				sku?: string;
				barcode?: string;
				price?: string;
				stock?: string;
			}
		>;
	};
};
export type SalesDraft = {
	pickup?: boolean;
	delivery?: boolean;
	pickup_address?: string;
	pickup_hours?: string;
	delivery_mode?: "" | "free" | "fixed";
	delivery_price?: string;
	payments?: {
		fulfillment: string;
		method: string;
		/** Empty when the owner does not take the method. */
		timing: string;
		percent: string;
		amount_minor: string;
	}[];
};
/** Never add a token. The server refuses it. */
export type TelegramDraft = {
	mode?: "new" | "existing";
	name?: string;
	username?: string;
};
export type DraftValues = {
	store: StoreDraft;
	product: ProductDraft;
	sales: SalesDraft;
	telegram: TelegramDraft;
};
/**
 * "failed" has a retry. "refused" means that the server does not accept the
 * values. "conflict" means that another window or device saved newer values.
 */
export type DraftStatus =
	| "saved"
	| "saving"
	| "offline"
	| "failed"
	| "refused"
	| "conflict";

type Answer = {
	key?: string;
	sections?: Partial<
		Record<StepKey, { version: number; values: object; product_id?: string }>
	>;
};
type Section = {
	version: number;
	values: object;
	/** The values as one text. */
	text: string;
	/** The text that the server has. */
	saved: string;
	/** Texts whose answer was lost. The server can have one of them. */
	lost: string[];
	problem?: "failed" | "refused" | "conflict";
	product?: string;
	timer?: ReturnType<typeof setTimeout>;
	sending?: Promise<void>;
};

const pause = 180;
/** One text for equal values. The order of the fields has no meaning. */
const textOf = (values: object) =>
	JSON.stringify(values, (_, value) =>
		value && typeof value === "object" && !Array.isArray(value)
			? Object.fromEntries(
					Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)),
				)
			: value,
	);
const waits = ({ text, saved, lost }: Section) =>
	text !== saved || lost.length > 0;

/** The draft of an account before its store, or the draft of one store. */
export class OpeningDraft {
	ready = false;
	error?: Error;
	/** Idempotency-Key for the creation of the store. */
	key?: string;
	/** Grows when the newer values of the server replace the typed ones. */
	revision = 0;
	private readonly sections: Record<StepKey, Section>;
	private readonly listeners = new Set<() => void>();
	private changes = 0;

	constructor(
		private readonly path: string,
		/** The store exists now, it has other data, or the launch ended the flow. */
		private readonly reread: () => Promise<unknown>,
	) {
		this.sections = Object.fromEntries(
			stepKeys.map((step) => [
				step,
				{ version: 0, values: {}, text: "{}", saved: "{}", lost: [] },
			]),
		) as unknown as Record<StepKey, Section>;
	}

	readonly subscribe = (notify: () => void) => {
		this.listeners.add(notify);
		return () => {
			this.listeners.delete(notify);
		};
	};
	readonly snapshot = () => this.changes;
	private notify() {
		this.changes++;
		for (const notify of this.listeners) notify();
	}

	value<S extends StepKey>(step: S) {
		return this.sections[step].values as DraftValues[S];
	}
	/** The product that the request_key of the product section created. */
	get product() {
		return this.sections.product.product;
	}
	status(step: StepKey, online: boolean): DraftStatus {
		const section = this.sections[step];
		if (section.problem === "conflict") return "conflict";
		if (!waits(section)) return "saved";
		if (section.problem === "refused") return "refused";
		if (!online) return "offline";
		return section.problem && !section.sending ? "failed" : "saving";
	}
	get touched() {
		return stepKeys.some((step) => this.sections[step].version > 0);
	}

	private read() {
		return request<Answer>(this.path);
	}
	private take(step: StepKey, answer: Answer) {
		const {
			version = 0,
			values = {},
			product_id,
		} = answer.sections?.[step] ?? {};
		const section = this.sections[step];
		clearTimeout(section.timer);
		const text = textOf(values);
		Object.assign(section, {
			version,
			values,
			text,
			saved: text,
			lost: [],
			problem: undefined,
			product: product_id,
		});
	}
	readonly open = async () => {
		this.error = undefined;
		this.notify();
		try {
			const answer = await this.read();
			this.key = answer.key;
			for (const step of stepKeys) this.take(step, answer);
			this.ready = true;
		} catch (error) {
			this.error = error as Error;
		}
		this.notify();
	};
	/** Takes the newer values. A section that waits for its own save keeps its values. */
	async load() {
		const answer = await this.read();
		await this.reread();
		this.key = answer.key;
		for (const step of stepKeys) {
			const section = this.sections[step];
			if (section.problem === "conflict" || !waits(section))
				this.take(step, answer);
		}
		this.revision++;
		this.notify();
	}

	set<S extends StepKey>(step: S, change: Partial<DraftValues[S]>) {
		this.replace(step, { ...this.sections[step].values, ...change });
	}
	private replace(step: StepKey, values: object) {
		const section = this.sections[step];
		const text = textOf(values);
		if (text === section.text) return;
		section.values = values;
		section.text = text;
		if (section.problem === "refused") section.problem = undefined;
		clearTimeout(section.timer);
		if (section.problem !== "conflict")
			section.timer = setTimeout(() => void this.flush(step), pause);
		this.notify();
	}
	/** The step saved the values in the store, so the draft forgets them. */
	clear(step: StepKey) {
		this.replace(step, {});
		void this.flush(step);
	}

	/** Saves now. False means that the server does not have the values. */
	async flush(step: StepKey) {
		const section = this.sections[step];
		clearTimeout(section.timer);
		section.sending ??= this.send(step).finally(() => {
			section.sending = undefined;
			this.notify();
		});
		await section.sending;
		return !waits(section) || section.problem === "refused";
	}
	readonly flushAll = async () =>
		(await Promise.all(stepKeys.map((step) => this.flush(step)))).every(
			Boolean,
		);

	private async send(step: StepKey) {
		const section = this.sections[step];
		if (section.problem) {
			if (section.problem !== "failed") return;
			section.problem = undefined;
		}
		while (waits(section)) {
			const { text, values, version } = section;
			this.notify();
			try {
				const answer = await request<Answer>(this.path, {
					method: "PUT",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						section: step,
						expected_version: version,
						values,
					}),
					// The last save continues when the page closes.
					keepalive: true,
				});
				const now = answer.sections?.[step];
				section.version = now?.version ?? version;
				section.product = now?.product_id;
				section.saved = text;
				section.lost = [];
				this.key = answer.key;
			} catch (error) {
				const { status, code } =
					error instanceof ApiError ? error : new ApiError(0);
				if (status === 0 || status === 408 || status >= 500) {
					if (!section.lost.includes(text)) section.lost.push(text);
					section.problem = "failed";
				} else if (code === "STALE_DRAFT") {
					if (section.lost.length && (await this.adopt(step))) continue;
					section.problem ??= "conflict";
				} else {
					section.problem =
						status === 413 || status === 422 ? "refused" : "failed";
					if (status === 409) void this.reread();
				}
				return;
			}
		}
	}
	/** The newer version can be an own save whose answer was lost. */
	private async adopt(step: StepKey) {
		const section = this.sections[step];
		try {
			const now = (await this.read()).sections?.[step];
			const text = textOf(now?.values ?? {});
			if (!now || !section.lost.includes(text)) return false;
			section.version = now.version;
			section.saved = text;
			section.lost = [];
			return true;
		} catch {
			section.problem = "failed";
			return false;
		}
	}
	/** Asks the server for the product of the last request_key. */
	async findProduct() {
		return (await this.read()).sections?.product?.product_id;
	}
}

/** Reads the draft while `enabled`. Mount the caller again for another path. */
export function useOpeningDraft(
	path: string,
	enabled: boolean,
	reread: () => Promise<unknown>,
) {
	const [draft] = useState(() => new OpeningDraft(path, reread));
	useSyncExternalStore(draft.subscribe, draft.snapshot);
	useEffect(() => {
		if (!enabled) return;
		void draft.open();
		return () => void draft.flushAll();
	}, [draft, enabled]);
	return draft;
}

const Current = createContext<OpeningDraft | undefined>(undefined);
/** The draft of one step. docs/store-onboarding.md has the contract. */
export function useDraft<S extends StepKey>(step: S) {
	const draft = useContext(Current);
	if (!draft) throw new Error("useDraft needs DraftArea");
	useSyncExternalStore(draft.subscribe, draft.snapshot);
	const online = useOnline();
	return {
		value: draft.value(step),
		status: draft.status(step, online),
		/** Merges the change, and saves it after a short pause. Undefined removes a field. */
		set: useCallback(
			(change: Partial<DraftValues[S]>) => draft.set(step, change),
			[draft, step],
		),
		/** Saves now. Do not write real data when it gives false. */
		flush: useCallback(() => draft.flush(step), [draft, step]),
		retry: useCallback(() => void draft.flush(step), [draft, step]),
		/** Call it after the step saved its real data. */
		clear: useCallback(() => draft.clear(step), [draft, step]),
		draft,
	};
}
/** What a form of the panel gets when it is a step of the flow. */
export type DraftOf<S extends StepKey> = Pick<
	ReturnType<typeof useDraft<S>>,
	"value" | "set" | "flush" | "clear"
>;

const inFlow = (path: string) => /(^|\/)open(\/|$)/.test(path);
/** Gives the draft to the step, saves it on time and shows its state. */
export function DraftArea({
	draft,
	step,
	ru,
	children,
}: {
	draft: OpeningDraft;
	step: StepKey;
	ru: boolean;
	children: ReactNode;
}) {
	const [asked, setAsked] = useState<(leave: boolean) => void>();
	const [leaving, setLeaving] = useState(false);
	const [exitAsked, setExitAsked] = useState(false);
	const [leaveFailed, setLeaveFailed] = useState(false);
	const online = useOnline();
	const stuck = stepKeys.some(
		(key) => !["saved", "saving"].includes(draft.status(key, online)),
	);
	const mayGo = useCallback(async () => {
		if (
			(await draft.flushAll()) &&
			stepKeys.every((key) => draft.status(key, true) === "saved")
		)
			return true;
		return new Promise<boolean>((resolve) => {
			setAsked(() => (leave: boolean) => {
				setAsked(undefined);
				resolve(leave);
			});
		});
	}, [draft]);
	useLeaveQuestion(mayGo);
	useBlocker({
		shouldBlockFn: async ({ next }) =>
			!inFlow(next.pathname) && !(await mayGo()),
		enableBeforeUnload: () => stuck,
	});
	useClosingConfirmation(stuck);
	// biome-ignore lint/correctness/useExhaustiveDependencies: a change of the step saves the step before it.
	useEffect(() => () => void draft.flushAll(), [draft, step]);
	useEffect(() => {
		const save = () => void draft.flushAll();
		const hide = () => {
			if (document.visibilityState === "hidden") save();
		};
		window.addEventListener("online", save);
		window.addEventListener("pagehide", save);
		document.addEventListener("focusout", save);
		document.addEventListener("visibilitychange", hide);
		return () => {
			window.removeEventListener("online", save);
			window.removeEventListener("pagehide", save);
			document.removeEventListener("focusout", save);
			document.removeEventListener("visibilitychange", hide);
		};
	}, [draft]);
	return (
		<Current value={draft}>
			<div className="mb-3 flex min-w-0 flex-wrap items-center justify-between gap-2 md:mb-4 md:border-b md:border-divider md:pb-3">
				<DraftState draft={draft} ru={ru} />
				<Button
					variant="ghost"
					size="sm"
					className="shrink-0"
					disabled={leaving}
					onClick={() => setExitAsked(true)}
				>
					{ru ? "Сохранить и выйти" : "Saqlab chiqish"}
				</Button>
			</div>
			{leaveFailed && (
				<p role="alert" className="type-small text-danger">
					{ru
						? "Не удалось выйти. Повторите."
						: "Chiqib bo‘lmadi. Qayta urining."}
				</p>
			)}
			{children}
			{exitAsked && (
				<ConfirmDialog
					title={ru ? "Продолжить позже?" : "Keyinroq davom etasizmi?"}
					text={
						ru
							? "Мы сохраним черновик и выйдем из аккаунта. После входа вы продолжите настройку. Магазин останется закрытым."
							: "Qoralamangiz saqlanadi va hisobdan chiqasiz. Qayta kirganda sozlashni davom ettirasiz. Do‘kon yopiq qoladi."
					}
					cancel={ru ? "Остаться" : "Qolish"}
					confirm={ru ? "Сохранить и выйти" : "Saqlab chiqish"}
					busy={leaving}
					onCancel={() => setExitAsked(false)}
					onConfirm={async () => {
						setExitAsked(false);
						setLeaveFailed(false);
						if (!(await mayLeave())) return;
						setLeaving(true);
						try {
							setLeaveFailed(!(await signOut(false)));
						} finally {
							setLeaving(false);
						}
					}}
				/>
			)}
			{asked && (
				<ConfirmDialog
					title={ru ? "Выйти без сохранения?" : "Saqlamasdan chiqasizmi?"}
					text={
						ru
							? "Последние изменения не сохранены. Если выйти сейчас, они пропадут."
							: "Oxirgi o‘zgarishlar saqlanmadi. Hozir chiqsangiz, ular yo‘qoladi."
					}
					cancel={ru ? "Остаться" : "Qolish"}
					confirm={ru ? "Выйти" : "Chiqish"}
					tone="danger"
					onCancel={() => asked(false)}
					onConfirm={() => asked(true)}
				/>
			)}
		</Current>
	);
}

type Text = [uz: string, ru: string];
const texts: Record<DraftStatus, Text> = {
	saved: ["Saqlandi", "Сохранено"],
	saving: ["Saqlanmoqda…", "Сохранение…"],
	offline: [
		"Internet yo‘q. Ulangach, o‘zi saqlanadi",
		"Нет интернета. Сохранится само после подключения",
	],
	failed: ["Saqlanmadi", "Не сохранено"],
	refused: [
		"Saqlanmadi. Yozganlaringizni tekshiring",
		"Не сохранено. Проверьте введённые данные",
	],
	conflict: [
		"Ma’lumotlar boshqa oynada yoki qurilmada o‘zgargan. Yangilasangiz, shu qadamda yozganlaringiz almashadi",
		"Данные изменены в другом окне или на другом устройстве. После обновления введённое на этом шаге заменится",
	],
};
/** From the worst state to the best one. */
const order = [
	"conflict",
	"failed",
	"refused",
	"offline",
	"saving",
	"saved",
] as const;
const icons = {
	saved: CircleCheck,
	saving: LoaderCircle,
	offline: CloudOff,
	failed: CircleAlert,
	refused: CircleAlert,
	conflict: CircleAlert,
};

/** One small state for all the steps. It stays in view while the page scrolls. */
function DraftState({ draft, ru }: { draft: OpeningDraft; ru: boolean }) {
	const online = useOnline();
	const [busy, setBusy] = useState(false);
	const states = stepKeys.map((step) => draft.status(step, online));
	const state = order.find((item) => states.includes(item)) ?? "saved";
	const calm = state === "saved" || state === "saving";
	const Icon = icons[state];
	const text = texts[state][ru ? 1 : 0];
	const act = async () => {
		setBusy(true);
		try {
			if (state === "conflict") await draft.load();
			else await draft.flushAll();
		} catch {
			/* The state and its button stay. */
		} finally {
			setBusy(false);
		}
	};
	return (
		<div className="pointer-events-none flex min-h-8 min-w-0 flex-1 justify-start">
			{(!calm || state === "saving" || draft.touched) && (
				<div
					data-draft={state}
					className={cn(
						"pointer-events-auto flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-md border px-3 py-1 type-small",
						calm
							? "border-divider bg-panel text-muted"
							: "w-full border-border bg-warning-soft text-ink shadow-card",
					)}
				>
					<span className="flex min-w-0 flex-[1_1_11rem] items-center gap-2">
						<Icon
							aria-hidden="true"
							size={16}
							className={cn("shrink-0", state === "saved" && "text-success")}
						/>
						{calm && text}
						{/* A screen reader hears only a problem, not each save. */}
						<output>{!calm && text}</output>
					</span>
					{(state === "failed" || state === "conflict") && (
						<Button
							variant="secondary"
							size="sm"
							disabled={busy}
							aria-busy={busy}
							onClick={() => void act()}
						>
							{state === "conflict"
								? ru
									? "Обновить"
									: "Yangilash"
								: ru
									? "Повторить"
									: "Qayta urinish"}
						</Button>
					)}
				</div>
			)}
		</div>
	);
}
