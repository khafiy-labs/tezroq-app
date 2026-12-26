import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { ConnectBot, ManageBot } from "../bot-owner";
import { Button } from "../button";
import { StatusBadge } from "../components";
import { useLoading } from "../loader";
import { Address, useOnboarding } from "../onboarding";
import { Card } from "../product-form";
import {
	changeState,
	failureText,
	reasonOf,
	type SalesState,
	salesStateKey,
	sellerTerms,
	steps,
	type Target,
	useSalesState,
} from "../sales-state";
import { request, type Store } from "../session";
import { LinkActions } from "../settings";
import { Notice } from "../states";
import {
	type Answer,
	type Bot,
	botKey,
	botPath,
	items,
	ownerReasons,
	reasons,
	refusalText,
	useStoreBot,
} from "../store-bot";
import { Failure } from "../stores";
import { useDraft } from "./draft";
import { StepBody } from "./frame";
import type { StepProps } from "./state";

/** Step 4: the bot of the store and the launch. */
export function TelegramStep({ store, setup, ru, refresh }: StepProps) {
	const client = useQueryClient();
	const query = useStoreBot(store);
	const typed = useDraft("telegram");
	// The section "store" of the draft has the address.
	const { value: kept, set: keep } = useDraft("store");
	const address = useOnboarding(store);
	const [cleaned, setCleaned] = useState<boolean>();
	// The address is a separate condition of this step.
	const connected = !!setup.steps
		.find(({ key }) => key === "telegram")
		?.issues.every((code) => code === "ADDRESS_REQUIRED");
	useLoading(query.isPending);
	const answer = query.data;
	const bot = answer?.bot;
	const working =
		bot?.synced_at &&
		!bot.sync_error &&
		!bot.pending.includes("webhook") &&
		!bot.pending.includes("menu");
	// The connection cards save the bot in the cache, and the step follows it.
	const seen = bot ? `${bot.bot_id} ${bot.sync_error} ${!!working}` : "";
	// biome-ignore lint/correctness/useExhaustiveDependencies: only a change of the bot reads the steps again.
	useEffect(() => {
		if (!answer || !!working === connected) return;
		void refresh();
		void client.invalidateQueries({ queryKey: salesStateKey(store.store_id) });
		void client.invalidateQueries({
			queryKey: ["store-onboarding", store.store_id],
		});
	}, [seen]);
	return (
		<StepBody
			title={ru ? "Telegram и запуск" : "Telegram va ishga tushirish"}
			hint={
				ru
					? "Подключите бота и откройте магазин."
					: "Botni ulang va do‘konni oching."
			}
			back="/open/sales"
			ru={ru}
		>
			{query.error && !answer ? (
				<Failure
					error={query.error}
					lang={ru ? "ru" : "uz-Latn"}
					retry={() => void query.refetch()}
				/>
			) : bot ? (
				<>
					<BotCard store={store} bot={bot} ru={ru} />
					<ManageBot
						key={bot.bot_id}
						practice={false}
						store={store}
						bot={bot}
						onRemoved={(result) => {
							setCleaned(result.cleaned);
							client.setQueryData(botKey(store), result);
						}}
						ru={ru}
					/>
				</>
			) : answer?.enabled ? (
				<ConnectBot
					store={store}
					cleaned={cleaned}
					ru={ru}
					managed={answer.managed_enabled === true}
					typed={typed}
				/>
			) : (
				answer && (
					<Notice
						tone="warning"
						title={
							ru
								? "Подключение бота пока недоступно. Ваш магазин сохранён"
								: "Bot ulash hozircha mavjud emas. Do‘koningiz saqlangan"
						}
					/>
				)
			)}
			{address.error && !address.data ? (
				<Failure
					error={address.error}
					lang={ru ? "ru" : "uz-Latn"}
					retry={() => void address.refetch()}
				/>
			) : (
				address.data?.enabled && (
					<Card title={ru ? "Адрес магазина" : "Do‘kon manzili"}>
						<Address
							store={store}
							state={address.data}
							ru={ru}
							typed={kept.address}
							onType={(address) => keep({ address })}
							onSaved={() => {
								void refresh();
								void client.invalidateQueries({
									queryKey: salesStateKey(store.store_id),
								});
							}}
						/>
					</Card>
				)
			)}
			{bot && <Launch store={store} refresh={refresh} ru={ru} />}
		</StepBody>
	);
}

/** The state of the bot and the way to send again what Telegram does not have. */
function BotCard({ store, bot, ru }: { store: Store; bot: Bot; ru: boolean }) {
	const i = ru ? 1 : 0;
	const client = useQueryClient();
	const foreign = bot.foreign_webhook;
	const code = foreign ? "BOT_WEBHOOK_FOREIGN" : bot.sync_error;
	const reason = ownerReasons[code] ?? reasons[code];
	const troubled = !!code || bot.pending.length > 0;
	const send = useMutation({
		mutationFn: () =>
			request<Answer>(botPath(store), {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					expected_version: bot.version,
					...(foreign && { apply: ["webhook"] }),
				}),
			}),
		onSuccess: (result) => client.setQueryData(botKey(store), result),
		onError: () => client.invalidateQueries({ queryKey: botKey(store) }),
	});
	return (
		<Card
			title={ru ? "Ваш бот" : "Botingiz"}
			aside={
				<StatusBadge tone={troubled ? "warning" : "success"}>
					{troubled
						? ru
							? "Не завершено"
							: "Tugallanmagan"
						: ru
							? "Подключён"
							: "Ulangan"}
				</StatusBadge>
			}
		>
			<div className="flex flex-wrap items-center justify-between gap-3">
				<strong className="min-w-0 text-ink">@{bot.username}</strong>
				<div className="flex flex-wrap gap-2">
					<LinkActions
						href={`https://t.me/${bot.username}`}
						open={ru ? "Открыть бота" : "Botni ochish"}
						ru={ru}
					/>
				</div>
			</div>
			{troubled && (
				<Notice
					tone="warning"
					title={
						ru
							? "Не всё дошло до Telegram"
							: "Hamma ma’lumot Telegramga yetmadi"
					}
					action={
						bot.pending.length > 0 &&
						code !== "BOT_TOKEN_REVOKED" && (
							<Button
								variant="secondary"
								size="sm"
								disabled={send.isPending}
								onClick={() => send.mutate()}
							>
								{foreign
									? ru
										? "Вернуть сообщения бота сюда"
										: "Bot xabarlarini shu yerga qaytarish"
									: ru
										? "Отправить ещё раз"
										: "Qayta yuborish"}
							</Button>
						)
					}
				>
					{bot.pending.length > 0 && (
						<ul className="m-0 list-disc ps-5">
							{bot.pending.map((item) => (
								<li key={item}>{items[item]?.[i] ?? item}</li>
							))}
						</ul>
					)}
					{reason && <span>{reason[i]}</span>}
					{send.error && (
						<span className="text-danger">{refusalText(send.error, ru)}</span>
					)}
				</Notice>
			)}
		</Card>
	);
}

type Missing = SalesState["steps"][number]["key"];
/** Where the owner completes a condition. The tests start on this page. */
const places: Partial<Record<Missing, string>> = {
	store_setup: "/open/store",
	chat: "/open/store",
	product: "/open/product",
	sales_policy: "/open/sales",
};

/** Opens the store. The server checks each condition again. */
function Launch({
	store,
	refresh,
	ru,
}: {
	store: Store;
	refresh: StepProps["refresh"];
	ru: boolean;
}) {
	const i = ru ? 1 : 0;
	const client = useQueryClient();
	const queryKey = salesStateKey(store.store_id);
	// The owner does the tests in Telegram and looks for the result here.
	const query = useSalesState(store, true, (data) =>
		data?.missing.live.length ? 5000 : false,
	);
	useLoading(query.isPending);
	const launch = useMutation({
		mutationFn: ({ version, state }: { version: number; state: Target }) =>
			changeState(store, version, state),
		onSuccess: async (data) => {
			client.setQueryData(queryKey, data);
			// The step stays busy until the success screen opens.
			await refresh();
		},
		onError: () => client.invalidateQueries({ queryKey }),
	});
	const { data } = query;
	if (!data)
		return query.error ? (
			<Failure
				error={query.error}
				lang={ru ? "ru" : "uz-Latn"}
				retry={() => void query.refetch()}
			/>
		) : null;
	const { live } = data.missing;
	const missing = data.steps.filter(({ key }) => live.includes(key));
	const open = (state: Target) =>
		launch.mutate({ version: data.version, state });
	return (
		<Card
			title={ru ? "Запуск магазина" : "Do‘konni ishga tushirish"}
			hint={
				live.length
					? ru
						? "Осталось выполнить эти условия."
						: "Ochish uchun quyidagilar qoldi."
					: ru
						? "Всё готово. После запуска магазин увидят все клиенты."
						: "Hammasi tayyor. Ishga tushirsangiz, do‘konni hamma mijoz ko‘radi."
			}
		>
			{missing.length > 0 && (
				<ul className="m-0 list-none p-0">
					{missing.map((step) => {
						const reason = reasonOf(step, ru);
						// The address is on this page.
						const place = step.issues.every(
							({ code }) => code === "ADDRESS_REQUIRED",
						)
							? undefined
							: places[step.key];
						return (
							<li
								key={step.key}
								className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-divider py-3 first:border-t-0"
							>
								<div className="grid min-w-0 flex-[1_1_14rem] gap-0.5">
									<strong className="text-ink">
										{steps[step.key].name[i]}
									</strong>
									<span className="type-small text-muted">
										{steps[step.key].text[i]}
									</span>
									{reason && (
										<span className="type-small text-ink">{reason}</span>
									)}
								</div>
								{place && (
									<Link
										to={place}
										className="flex min-h-(--size-tap) items-center type-small font-semibold text-link"
									>
										{place === "/messages"
											? ru
												? "Ответить на вопрос"
												: "Savolga javob berish"
											: ru
												? "Открыть"
												: "Ochish"}
									</Link>
								)}
							</li>
						);
					})}
				</ul>
			)}
			{!!data.unchecked?.length && (
				<p className="m-0 type-small text-muted">{sellerTerms.warning[i]}</p>
			)}
			{launch.error && (
				<p role="alert" className="m-0 type-small text-danger">
					{failureText(launch.error, ru)}
				</p>
			)}
			<div className="flex flex-wrap gap-2 bg-panel pb-[max(0.75rem,env(safe-area-inset-bottom),var(--tg-safe-bottom,0px))] pt-2">
				<Button
					className="min-h-(--size-tap) px-6 max-sm:w-full"
					disabled={live.length > 0 || launch.isPending}
					aria-busy={launch.isPending}
					onClick={() => open("live")}
				>
					{ru ? "Запустить магазин" : "Do‘konni ishga tushirish"}
				</Button>
			</div>
		</Card>
	);
}
