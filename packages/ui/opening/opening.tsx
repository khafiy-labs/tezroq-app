// The one flow that opens a new store. docs/store-onboarding.md has the rules.
import { useQueryClient } from "@tanstack/react-query";
import { Navigate, useNavigate } from "@tanstack/react-router";
import { useLoading } from "../loader";
import { ApiError, type Store } from "../session";
import { Failure } from "../stores";
import { DraftArea, useOpeningDraft } from "./draft";
import { StepList } from "./frame";
import { Launched } from "./launched";
import {
	isOwn,
	setupKey,
	type StepKey,
	type StepProps,
	stepKeys,
	useSetup,
} from "./state";
import { ProductStep } from "./step-product";
import { SalesStep } from "./step-sales";
import { NewStore, StoreStep } from "./step-store";
import { TelegramStep } from "./step-telegram";

const pages: Record<StepKey, (props: StepProps) => React.ReactNode> = {
	store: StoreStep,
	product: ProductStep,
	sales: SalesStep,
	telegram: TelegramStep,
};
/** Addresses of the flow. The router needs each one. */
export const openingPaths = [
	"/open",
	...stepKeys.map((key) => `/open/${key}`),
	"/open/done",
];
/** Parent pages for the back button of Telegram. */
export const openingParents: Record<string, string> = Object.fromEntries(
	stepKeys.slice(1).map((key, at) => [`/open/${key}`, `/open/${stepKeys[at]}`]),
);

/** Mount it with the store ID as the key. */
export function Opening({
	store: active,
	path,
	ru,
}: {
	/** The active store of the session. An employee can have one and still open an own store. */
	store?: Store;
	path: string;
	ru: boolean;
}) {
	const navigate = useNavigate();
	const client = useQueryClient();
	const store = active && isOwn(active) ? active : undefined;
	const query = useSetup(store?.store_id ?? "", !!store);
	const opened = store?.launched === true;
	const draft = useOpeningDraft(
		store
			? `stores/${encodeURIComponent(store.store_id)}/setup/draft`
			: "setup/draft",
		!opened,
		async () => {
			if (store)
				await client.invalidateQueries({ queryKey: setupKey(store.store_id) });
			await client.invalidateQueries({ queryKey: ["my-stores"] });
		},
	);
	const waiting = !opened && !draft.ready && !draft.error;
	useLoading((!!store && query.isPending) || waiting);
	const asked = path.split("/")[2] ?? "";
	const failure = (error: Error, retry: () => unknown) => (
		<Failure
			error={error}
			lang={ru ? "ru" : "uz-Latn"}
			retry={() => void retry()}
		/>
	);
	if (!store) {
		if (asked && asked !== "store") return <Navigate to="/open" replace />;
		if (draft.error) return failure(draft.error, draft.open);
		if (!draft.ready) return null;
		return (
			<div className="flex min-h-[calc(100dvh-var(--bar)-2rem)] flex-col md:grid md:h-full md:min-h-0 md:grid-cols-[15rem_minmax(0,1fr)]">
				<StepList step="store" current="store" ru={ru} />
				<div
					data-opening-content
					className="min-w-0 scroll-pb-24 max-md:flex max-md:flex-1 max-md:flex-col md:min-h-0 md:overflow-y-auto md:px-5 md:pt-5"
				>
					<DraftArea draft={draft} step="store" ru={ru}>
						<NewStore key={draft.revision} employee={!!active} ru={ru} />
					</DraftArea>
				</div>
			</div>
		);
	}
	const setup = query.data;
	if (!setup) {
		// A store older than the flow has no setup.
		if (query.error instanceof ApiError && query.error.status === 404)
			return <Navigate to="/" replace />;
		return query.error ? failure(query.error, query.refetch) : null;
	}
	if (setup.launched_at)
		return asked === "done" ? (
			<Launched store={store} ru={ru} />
		) : (
			<Navigate to="/open/done" replace />
		);
	const current = setup.step ?? "store";
	const at = stepKeys.indexOf(asked as StepKey);
	if (at < 0 || at > stepKeys.indexOf(current))
		return <Navigate to={`/open/${current}`} replace />;
	if (draft.error) return failure(draft.error, draft.open);
	if (!draft.ready) return null;
	const step = stepKeys[at];
	const Step = pages[step];
	const refresh = async () => {
		const { data, isError } = await query.refetch();
		return isError ? undefined : data;
	};
	return (
		<div className="flex min-h-[calc(100dvh-var(--bar)-2rem)] flex-col md:grid md:h-full md:min-h-0 md:grid-cols-[15rem_minmax(0,1fr)]">
			<StepList step={step} current={current} steps={setup.steps} ru={ru} />
			<div
				data-opening-content
				className="min-w-0 scroll-pb-24 max-md:flex max-md:flex-1 max-md:flex-col md:min-h-0 md:overflow-y-auto md:px-5 md:pt-5"
			>
				<DraftArea draft={draft} step={step} ru={ru}>
					<Step
						key={`${step}:${draft.revision}`}
						store={store}
						setup={setup}
						ru={ru}
						refresh={refresh}
						next={async () => {
							const fresh = await refresh();
							const ready = !!fresh?.steps.find(({ key }) => key === step)
								?.ready;
							if (ready && at + 1 < stepKeys.length)
								await navigate({ to: `/open/${stepKeys[at + 1]}` });
							return ready;
						}}
					/>
				</DraftArea>
			</div>
		</div>
	);
}
