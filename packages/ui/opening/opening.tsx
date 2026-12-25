// The one flow that opens a new store. docs/store-onboarding.md has the rules.
import { Navigate, useNavigate } from "@tanstack/react-router";
import { useLoading } from "../loader";
import { ApiError, type Store } from "../session";
import { Failure } from "../stores";
import { StepList } from "./frame";
import { Launched } from "./launched";
import {
	isOwn,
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
	const store = active && isOwn(active) ? active : undefined;
	const query = useSetup(store?.store_id ?? "", !!store);
	useLoading(!!store && query.isPending);
	const asked = path.split("/")[2] ?? "";
	if (!store)
		return asked && asked !== "store" ? (
			<Navigate to="/open" replace />
		) : (
			<>
				<StepList step="store" current="store" ru={ru} />
				<NewStore employee={!!active} ru={ru} />
			</>
		);
	const setup = query.data;
	if (!setup) {
		// A store older than the flow has no setup.
		if (query.error instanceof ApiError && query.error.status === 404)
			return <Navigate to="/" replace />;
		return query.error ? (
			<Failure
				error={query.error}
				lang={ru ? "ru" : "uz-Latn"}
				retry={() => void query.refetch()}
			/>
		) : null;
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
	const step = stepKeys[at];
	const Step = pages[step];
	const refresh = async () => {
		const { data, isError } = await query.refetch();
		return isError ? undefined : data;
	};
	return (
		<>
			<StepList step={step} current={current} steps={setup.steps} ru={ru} />
			<Step
				key={step}
				store={store}
				setup={setup}
				ru={ru}
				refresh={refresh}
				next={async () => {
					const fresh = await refresh();
					const ready = !!fresh?.steps.find(({ key }) => key === step)?.ready;
					if (ready && at + 1 < stepKeys.length)
						await navigate({ to: `/open/${stepKeys[at + 1]}` });
					return ready;
				}}
			/>
		</>
	);
}
