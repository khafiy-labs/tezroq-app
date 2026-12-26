import { useState } from "react";
import { Button } from "../button";
import { SalesTermsPage } from "../sales-terms";
import { useDraft } from "./draft";
import { StepBody } from "./frame";
import type { StepProps } from "./state";

/** Step 3: how the buyer receives and pays. Step 1 already has the way to order. */
export function SalesStep({ store, ru, next }: StepProps) {
	const [failed, setFailed] = useState(false);
	const typed = useDraft("sales");
	return (
		<StepBody
			title={ru ? "Получение и оплата" : "Olish va to‘lov"}
			hint={
				ru
					? "Выберите, как клиент получит заказ и как заплатит."
					: "Mijoz buyurtmani qanday olishi va to‘lashini tanlang."
			}
			back="/open/product"
			action={
				<Button
					type="submit"
					form="opening-sales"
					className="min-h-(--size-tap) px-6"
				>
					{ru ? "Продолжить" : "Davom etish"}
				</Button>
			}
			ru={ru}
		>
			<SalesTermsPage
				store={store}
				ru={ru}
				typed={typed}
				onDone={() => void next().then((ready) => setFailed(!ready))}
			/>
			{failed && (
				<p role="alert" className="m-0 type-small text-danger">
					{ru
						? "Не удалось перейти дальше. Проверьте условия и повторите"
						: "Keyingi qadamga o‘tib bo‘lmadi. Shartlarni tekshirib, qayta urining"}
				</p>
			)}
		</StepBody>
	);
}
