import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Button } from "../button";
import { NewProduct } from "../product-form";
import { ProductPage } from "../product-page";
import { ApiError } from "../session";
import { Notice } from "../states";
import { useDraft } from "./draft";
import { StepBody } from "./frame";
import { StepProduct, type StepProps, StepSaved } from "./state";

/** Step 2: the first product. The product form saves it and has its own buttons. */
export function ProductStep({ store, setup, ru, next, refresh }: StepProps) {
	const state = setup.steps.find(({ key }) => key === "product");
	const client = useQueryClient();
	const { draft, value, set, flush, clear } = useDraft("product");
	// A saved draft keeps the open form. After a reload the same product opens.
	const [product, setProduct] = useState(() => {
		// The form needs the versions of now, not the ones of an earlier visit.
		client.removeQueries({ queryKey: ["product", store.store_id] });
		return (value.product_id || draft.product) && state?.product_id
			? value.product_id || draft.product
			: value.request_key
				? draft.product
				: state?.product_id;
	});
	const target = useRef(
		value.request_key || !product
			? { request_key: value.request_key ?? crypto.randomUUID() }
			: { product_id: product },
	);
	const [generation, setGeneration] = useState(0);
	const remove = async () => {
		clear();
		target.current = { request_key: crypto.randomUUID() };
		setProduct(undefined);
		setGeneration((n) => n + 1);
		setUnpublished(false);
		await flush();
		const fresh = await refresh();
		const replacement = fresh?.steps.find(
			({ key }) => key === "product",
		)?.product_id;
		if (replacement) {
			target.current = { product_id: replacement };
			setProduct(replacement);
			setGeneration((n) => n + 1);
		}
	};
	const step = {
		value,
		set,
		flush,
		clear,
		remove,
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
	};
	const [unpublished, setUnpublished] = useState(
		!!state?.issues.includes("PRODUCT_NOT_ON_SALE"),
	);
	return (
		<StepBody
			title={ru ? "Первый товар" : "Birinchi mahsulot"}
			hint={
				ru
					? "Чтобы продолжить, выставьте один товар на продажу. До запуска магазина клиенты его не увидят. Черновик можно сохранить и завершить позже."
					: "Davom etish uchun bitta mahsulotni sotuvga chiqaring. Do‘kon ishga tushmaguncha mijozlar uni ko‘rmaydi. Qoralamani keyin yakunlash mumkin."
			}
			back="/open/store"
			action={
				state?.ready && (
					<Button
						className="min-h-(--size-tap) px-6"
						onClick={() => void next()}
					>
						{ru ? "Продолжить" : "Davom etish"}
					</Button>
				)
			}
			ru={ru}
		>
			{state?.ready ? (
				<div className="flex flex-wrap items-center justify-between gap-3 rounded-md bg-success-soft p-4">
					<strong className="type-body-strong text-success">
						{ru ? "Товар в продаже" : "Mahsulot sotuvda"}
					</strong>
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
						<ProductPage key={generation} store={store} ru={ru} id={product} />
					) : (
						<NewProduct key={generation} store={store} ru={ru} />
					)}
				</StepProduct>
			</StepSaved>
		</StepBody>
	);
}
