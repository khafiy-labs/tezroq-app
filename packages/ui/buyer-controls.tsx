import { Minus, Plus } from "lucide-react";
import { cn } from "./cn";

export { imageTypes } from "./components";
export {
	Banknote,
	Check,
	ChevronRight,
	Copy,
	CopyCheck,
	CreditCard,
	Expand,
	Hourglass,
	ImagePlus,
	LayoutGrid,
	Link as LinkIcon,
	Package,
	ReceiptText,
	Search,
	Send,
	ShoppingCart,
	Store,
	Trash2,
	Truck,
	WifiOff,
} from "lucide-react";

export function Quantity({
	value,
	onChange,
	ru,
	tall,
}: {
	value: number;
	onChange: (v: number) => void;
	ru: boolean;
	/** Same height as the main action beside it. */
	tall?: boolean;
}) {
	const button = cn(
		"grid w-(--size-tap) cursor-pointer place-items-center rounded-[14px] disabled:cursor-default disabled:text-muted disabled:opacity-50",
		tall ? "h-13.5" : "h-(--size-tap)",
	);
	return (
		<div className="inline-flex shrink-0 items-center rounded-[14px] bg-panel-sunken font-bold tabular-nums">
			<button
				className={button}
				type="button"
				disabled={value <= 1}
				aria-label={ru ? "Уменьшить" : "Kamaytirish"}
				onClick={() => onChange(value - 1)}
			>
				<Minus size={18} />
			</button>
			<span aria-live="polite" className="min-w-5.5 text-center">
				{value}
			</span>
			<button
				className={button}
				type="button"
				disabled={value >= 99}
				aria-label={ru ? "Увеличить" : "Ko‘paytirish"}
				onClick={() => onChange(value + 1)}
			>
				<Plus size={18} />
			</button>
		</div>
	);
}
