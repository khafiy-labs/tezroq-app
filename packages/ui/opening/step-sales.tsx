import { useState } from "react";
import { SalesTermsPage } from "../sales-terms";
import { StepBody } from "./frame";
import type { StepProps } from "./state";

/** Step 3: how the buyer receives and pays. Step 1 already has the way to order. */
export function SalesStep({ store, ru, next }: StepProps) {
	const [failed, setFailed] = useState(false);
	return (
		<StepBody
			title={ru ? "Получение и оплата" : "Olish va to‘lov"}
			hint={
				ru
					? "Выберите, как покупатель получит заказ и как заплатит."
					: "Xaridor buyurtmani qanday olishi va to‘lashini tanlang."
			}
			back="/open/product"
			ru={ru}
		>
			<SalesTermsPage
				store={store}
				ru={ru}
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
