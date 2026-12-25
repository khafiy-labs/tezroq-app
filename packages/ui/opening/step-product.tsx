import { useState } from "react";
import { Button } from "../button";
import { NewProduct } from "../product-form";
import { ProductPage } from "../product-page";
import { Notice } from "../states";
import { StepBody } from "./frame";
import { StepSaved, type StepProps } from "./state";

/** Step 2: the first product. The product form saves it and has its own buttons. */
export function ProductStep({ store, setup, ru, next }: StepProps) {
	const state = setup.steps.find(({ key }) => key === "product");
	// A saved draft keeps the open form. After a reload the same product opens.
	const [product] = useState(state?.product_id);
	const [unpublished, setUnpublished] = useState(
		!!state?.issues.includes("PRODUCT_NOT_ON_SALE"),
	);
	return (
		<StepBody
			title={ru ? "Первый товар" : "Birinchi mahsulot"}
			hint={
				ru
					? "Покупатель увидит его в магазине. Другие товары можно добавить позже."
					: "Xaridor uni do‘koningizda ko‘radi. Boshqa mahsulotlarni keyin qo‘shasiz."
			}
			back="/open/store"
			ru={ru}
		>
			{state?.ready ? (
				<div className="flex flex-wrap items-center justify-between gap-3 rounded-md bg-success-soft p-4">
					<strong className="type-body-strong text-success">
						{ru ? "Товар опубликован" : "Mahsulot e’lon qilingan"}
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
								? "Чтобы продолжить, опубликуйте товар"
								: "Davom etish uchun mahsulotni e’lon qiling"
						}
					/>
				)
			)}
			<StepSaved
				value={() => void next().then((ready) => setUnpublished(!ready))}
			>
				{product ? (
					<ProductPage store={store} ru={ru} id={product} />
				) : (
					<NewProduct store={store} ru={ru} />
				)}
			</StepSaved>
		</StepBody>
	);
}
