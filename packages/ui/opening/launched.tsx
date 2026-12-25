import { useQueryClient } from "@tanstack/react-query";
import { Link, Navigate } from "@tanstack/react-router";
import { CircleCheck } from "lucide-react";
import { useEffect } from "react";
import { buttonVariants } from "../button";
import { cn } from "../cn";
import { useLoading } from "../loader";
import { useOnboarding } from "../onboarding";
import { useSalesState } from "../sales-state";
import type { MyStores, Store } from "../session";
import { LinkActions, useStorefront } from "../settings";
import { Failure } from "../stores";
import { Logo } from "../store-form";

/** The success screen. The server already keeps the time of the launch. */
export function Launched({ store, ru }: { store: Store; ru: boolean }) {
	const client = useQueryClient();
	const sales = useSalesState(store);
	const address = useOnboarding(store);

	const front = useStorefront(store);
	useLoading(sales.isPending || address.isPending);
	// The panel opens only after the list of stores knows about the launch.
	const stale = store.launched === false;
	useEffect(() => {
		if (!stale || sales.data?.state !== "live") return;
		client.setQueriesData<MyStores>(
			{ queryKey: ["my-stores"] },
			(data) =>
				data && {
					...data,
					stores: data.stores.map((s) =>
						s.store_id === store.store_id ? { ...s, launched: true } : s,
					),
				},
		);
		void client.invalidateQueries({ queryKey: ["my-stores"] });
	}, [client, stale, store.store_id, sales.data?.state]);
	if (sales.isPending || address.isPending) return null;
	if (sales.error || address.error)
		return (
			<Failure
				error={(sales.error ?? address.error)!}
				lang={ru ? "ru" : "uz-Latn"}
				retry={() => {
					void sales.refetch();
					void address.refetch();
				}}
			/>
		);
	const state = sales.data?.state;
	if (state !== "live" || store.suspended_reason)
		return <Navigate to="/" replace />;
	const link = address.data?.public_url ?? "";
	return (
		<section
			aria-labelledby="step-title"
			className="mx-auto grid max-w-lg justify-items-center gap-5 rounded-md border border-divider bg-panel p-6 text-center shadow-card max-sm:p-4"
		>
			<CircleCheck aria-hidden="true" size={40} className="text-success" />
			<h1 id="step-title" className="m-0 type-title-lg text-ink">
				{ru ? "Ваш магазин запущен" : "Do‘koningiz ishga tushdi"}
			</h1>
			<Logo
				name={store.name}
				url={front.logo}
				className="size-22 rounded-md type-title"
			/>
			<strong className="type-heading text-ink">{store.name}</strong>
			{!link && (
				<p className="m-0 type-small text-muted">
					{ru
						? "Ссылку пока нельзя открыть. Проверьте подключение бота в панели."
						: "Havola hozircha ochilmaydi. Panelda bot ulanishini tekshiring."}
				</p>
			)}
			{link && (
				<>
					<span className="w-full rounded-sm bg-panel-sunken p-3 type-small break-all text-ink">
						{link}
					</span>
					<div className="flex flex-wrap justify-center gap-2">
						<LinkActions
							href={link}
							open={ru ? "Открыть магазин" : "Do‘konni ochish"}
							ru={ru}
						/>
						<a
							className={cn(
								buttonVariants({ variant: "secondary" }),
								"no-underline",
							)}
							href={`https://t.me/share/url?url=${encodeURIComponent(link)}`}
							target="_blank"
							rel="noreferrer"
						>
							{ru ? "Поделиться в Telegram" : "Telegramda ulashish"}
						</a>
					</div>
				</>
			)}
			<Link
				to="/"
				className={cn(buttonVariants({ size: "block" }), "no-underline")}
			>
				{ru ? "Перейти в панель" : "Panelga o‘tish"}
			</Link>
		</section>
	);
}
