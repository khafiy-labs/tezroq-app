import { useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import { Button } from "../button";
import { NewProduct } from "../product-form";
import { ProductPage } from "../product-page";
import { ApiError } from "../session";
import { Notice } from "../states";
import { useDraft } from "./draft";
import { StepBody } from "./frame";
import { StepProduct, StepSaved, type StepProps } from "./state";

/** Step 2: the first product. The product form saves it and has its own buttons. */
export function ProductStep({ store, setup, ru, next }: StepProps) {
	const state = setup.steps.find(({ key }) => key === "product");
	const client = useQueryClient();
	const { draft, value, set, flush, clear } = useDraft("product");
	// A saved draft keeps the open form. After a reload the same product opens.
	const [product] = useState(() => {
		// The form needs the versions of now, not the ones of an earlier visit.
		client.removeQueries({ queryKey: ["product", store.store_id] });
		return (
			value.product_id ||
			draft.product ||
			(value.request_key ? undefined : state?.product_id)
		);
	});
	const target = useRef(
		value.request_key || !product
			? { request_key: value.request_key ?? crypto.randomUUID() }
			: { product_id: product },
	);
	const step = useMemo(
		() => ({
			value,
			set,
			flush,
			clear,
			keep: (typed: typeof value) => set({ ...typed, ...target.current }),
			request: {
				key: () => target.current.request_key ?? crypto.randomUUID(),
				find: () => draft.findProduct(),
				renew: async () => {
					target.current = { request_key: crypto.randomUUID() };
					set(target.current);
					if (!(await flush())) throw new ApiError(0);
				},
			},
		}),
		[value, set, flush, clear, draft],
	);
	const [unpublished, setUnpublished] = useState(
		!!state?.issues.includes("PRODUCT_NOT_ON_SALE"),
	);
	return (
		<StepBody
			title={ru ? "Первый товар" : "Birinchi mahsulot"}
			hint={
				ru
					? "Клиент увидит его в магазине. Другие товары можно добавить позже."
					: "Mijoz uni do‘koningizda ko‘radi. Boshqa mahsulotlarni keyin qo‘shasiz."
			}
			back="/open/store"
			ru={ru}
		>
			{state?.ready ? (
				<div className="flex flex-wrap items-center justify-between gap-3 rounded-md bg-success-soft p-4">
					<strong className="type-body-strong text-success">
						{ru ? "Товар в продаже" : "Mahsulot sotuvda"}
					</strong>
					<Button className="max-sm:w-full" onClick={() => void next()}>
						{ru ? "Продолжить" : "Davom etish"}
					</Button>
				</div>
			) : (
				unpublished && (
					<Notice
						tone="warning"
						title={
							ru
								? "Чтобы продолжить, выставьте товар на продажу"
								: "Davom etish uchun mahsulotni sotuvga chiqaring"
						}
					/>
				)
			)}
			<StepSaved
				value={() => void next().then((ready) => setUnpublished(!ready))}
			>
				<StepProduct value={step}>
					{product ? (
						<ProductPage store={store} ru={ru} id={product} />
					) : (
						<NewProduct store={store} ru={ru} />
					)}
				</StepProduct>
			</StepSaved>
		</StepBody>
	);
}
