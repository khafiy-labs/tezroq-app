import { Minus, Plus } from "lucide-react";
export {
	ShoppingBag,
	Package,
	Store,
	Truck,
	Wallet,
	ArrowLeft,
	ArrowRight,
	Check,
	Search,
	Trash2,
	Clock,
	FileText,
	ChevronRight,
	UserRound,
} from "lucide-react";
export function Quantity({
	value,
	onChange,
	ru,
}: {
	value: number;
	onChange: (v: number) => void;
	ru: boolean;
}) {
	return (
		<div className="inline-flex shrink-0 items-center rounded-md bg-panel-sunken type-body-strong tabular-nums">
			<button
				className="grid size-(--size-tap) cursor-pointer place-items-center text-link disabled:text-muted disabled:opacity-40"
				type="button"
				disabled={value <= 1}
				aria-label={ru ? "Уменьшить" : "Kamaytirish"}
				onClick={() => onChange(value - 1)}
			>
				<Minus size={18} />
			</button>
			<span className="min-w-5 text-center">{value}</span>
			<button
				className="grid size-(--size-tap) cursor-pointer place-items-center text-link disabled:opacity-40"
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
