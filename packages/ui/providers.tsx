import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import google from "./assets/google.svg";
import telegram from "./assets/telegram.svg";
import { Button } from "./button";
import { cn } from "./cn";
import { rememberPage } from "./session";

const known = [
	["google", "Google", google],
	["telegram", "Telegram", telegram],
] as const;

// The sign-in form can paint the final controls before discovery finishes.
// These entries are for display only and never populate the account query.
export const pendingProviders = known.map(([id, name, icon]) => ({
	id,
	name,
	icon,
	linked: false,
}));

export function useProviders() {
	return useQuery({
		queryKey: ["login-providers"],
		queryFn: async ({ signal }) => {
			const response = await fetch("/api/v1/auth/providers", {
				cache: "no-store",
				signal,
			});
			if (!response.ok) throw new Error();
			const data: { providers: string[]; linked: string[] } =
				await response.json();
			return known
				.filter(([id]) => data.providers.includes(id))
				.map(([id, name, icon]) => ({
					id,
					name,
					icon,
					linked: data.linked.includes(id),
				}));
		},
	});
}

/** Opens the provider in this tab. The API finishes the login and returns to /sign-in. */
function useStart() {
	const [busy, setBusy] = useState("");
	const [failed, setFailed] = useState(false);
	useEffect(() => {
		// The Back button can restore this page with its state.
		const restored = (e: PageTransitionEvent) => e.persisted && setBusy("");
		window.addEventListener("pageshow", restored);
		return () => window.removeEventListener("pageshow", restored);
	}, []);
	async function start(provider: string, link: boolean) {
		setBusy(provider);
		setFailed(false);
		try {
			const response = await fetch(`/api/v1/auth/${provider}/start`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ link }),
			});
			if (!response.ok) throw new Error();
			location.assign((await response.json()).url);
		} catch {
			setBusy("");
			setFailed(true);
		}
	}
	return { busy, failed, start };
}

function Failure({ ru }: { ru: boolean }) {
	return (
		<p role="alert" className="m-0 type-small text-danger">
			{ru
				? "Не удалось открыть страницу входа. Повторите попытку"
				: "Kirish oynasi ochilmadi. Qayta urinib ko‘ring"}
		</p>
	);
}

type Providers = NonNullable<ReturnType<typeof useProviders>["data"]>;

export function ProviderButtons({
	items,
	pending,
	ru,
}: {
	items: Providers;
	pending: boolean;
	ru: boolean;
}) {
	const { busy, failed, start } = useStart();
	return (
		<div className="grid gap-2.5">
			{items.map(({ id, name, icon }) => (
				<Button
					key={id}
					variant="secondary"
					size="block"
					className={cn(
						"min-h-12 gap-2.5",
						pending &&
							"disabled:cursor-progress disabled:border-divider disabled:bg-panel disabled:text-ink",
					)}
					disabled={pending || !!busy}
					aria-busy={pending || busy === id}
					onClick={() => start(id, false)}
				>
					<img src={icon} alt="" className="size-5" />
					{ru ? `Войти через ${name}` : `${name} orqali kirish`}
				</Button>
			))}
			{failed && <Failure ru={ru} />}
		</div>
	);
}

export function LinkedProviders({ ru }: { ru: boolean }) {
	const providers = useProviders();
	const { busy, failed, start } = useStart();
	if (!providers.data?.length) return null;
	return (
		<section className="grid gap-2 border-b border-divider pb-3">
			<strong className="type-small text-muted">
				{ru ? "Способы входа" : "Kirish usullari"}
			</strong>
			{providers.data.map(({ id, name, icon, linked }) => (
				<div key={id} className="flex min-h-10 items-center gap-2.5">
					<img src={icon} alt="" className="size-5" />
					<span className="me-auto">{name}</span>
					{linked ? (
						<span className="type-small text-success">
							{ru ? "Подключён" : "Ulangan"}
						</span>
					) : (
						<Button
							variant="secondary"
							size="sm"
							disabled={!!busy}
							aria-busy={busy === id}
							onClick={() => {
								rememberPage();
								void start(id, true);
							}}
						>
							{ru ? "Подключить" : "Ulash"}
							<span className="sr-only">{name}</span>
						</Button>
					)}
				</div>
			))}
			{failed && <Failure ru={ru} />}
		</section>
	);
}
