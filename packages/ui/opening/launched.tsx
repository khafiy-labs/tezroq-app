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
import { botLink, useStoreBot } from "../store-bot";
import { Logo } from "../store-form";

/** The success screen. The server already keeps the time of the launch. */
export function Launched({ store, ru }: { store: Store; ru: boolean }) {
	const client = useQueryClient();
	const sales = useSalesState(store);
	const address = useOnboarding(store);
	const bot = useStoreBot(store);
	const front = useStorefront(store);
	useLoading(sales.isPending || address.isPending || bot.isPending);
	// The panel opens only after the list of stores knows about the launch.
	const stale = store.launched === false;
	useEffect(() => {
		if (!stale) return;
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
	}, [client, stale, store.store_id]);
	if (sales.isPending || address.isPending || bot.isPending) return null;
	const state = sales.data?.state;
	// A paused store has nothing to celebrate, and its link does not sell.
	if (state === "paused" || state === "draft")
		return <Navigate to="/" replace />;
	const own = address.data;
	const link =
		own?.enabled && own.address_set && own.bot_ready
			? `https://${own.slug}.${own.domain}`
			: botLink(bot.data?.bot, store.slug) ||
				(bot.data?.bot ? `https://t.me/${bot.data.bot.username}` : "");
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
