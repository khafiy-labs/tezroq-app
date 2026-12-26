import {
	type LucideIcon,
	CircleDashed,
	House,
	ClipboardList,
	Plus,
	Package,
	Warehouse,
	CalendarClock,
	UsersRound,
	MapPin,
	Truck,
	ArrowLeftRight,
	Undo2,
	ChartNoAxesCombined,
	Palette,
	ContactRound,
	Blocks,
	Settings2,
	CreditCard,
	Gem,
	LayoutGrid,
	ShoppingCart,
	Globe,
	Moon,
	Sun,
	BanknoteArrowDown,
	ListChecks,
	PackageMinus,
	ReceiptText,
	ClipboardPlus,
	TrendingUp,
	Store,
	CircleUserRound,
	MessagesSquare,
	X,
} from "lucide-react";
import { cn } from "./cn";
const icons: Record<string, LucideIcon> = {
	home: House,
	orders: ClipboardList,
	create: Plus,
	products: Package,
	menu: LayoutGrid,
	close: X,
	inventory: Warehouse,
	reservations: CalendarClock,
	customers: UsersRound,
	messages: MessagesSquare,
	addresses: MapPin,
	delivery: Truck,
	transactions: ArrowLeftRight,
	refunds: Undo2,
	reports: ChartNoAxesCombined,
	design: Palette,
	payments: CreditCard,
	staff: ContactRound,
	integrations: Blocks,
	settings: Settings2,
	plan: Gem,
	catalog: LayoutGrid,
	cart: ShoppingCart,
	history: ReceiptText,
	globe: Globe,
	moon: Moon,
	sun: Sun,
	receipt: BanknoteArrowDown,
	tasks: ListChecks,
	low: PackageMinus,
	due: ReceiptText,
	new: ClipboardPlus,
	handover: TrendingUp,
	store: Store,
	account: CircleUserRound,
};

/** A window with a side panel. The panel is narrow when the sidebar is narrow. */
export function SidebarIcon({ compact }: { compact: boolean }) {
	return (
		<svg
			aria-hidden="true"
			viewBox="0 0 24 24"
			className="size-5.5 shrink-0"
			fill="none"
		>
			<rect
				x="2.9"
				y="4.4"
				width="18.2"
				height="15.2"
				rx="4.6"
				stroke="currentColor"
				strokeWidth="1.8"
			/>
			<rect
				x="6"
				y="7.5"
				height="9"
				rx="1.4"
				fill="currentColor"
				className={cn(
					"motion-safe:transition-[width] motion-safe:duration-200 motion-safe:ease-out",
					compact ? "w-[2.8px]" : "w-[6.4px]",
				)}
			/>
		</svg>
	);
}
export function NavIcon({
	name,
	className,
}: {
	name: string;
	className?: string;
}) {
	const Icon = Object.hasOwn(icons, name) ? icons[name] : CircleDashed;
	return (
		<Icon
			aria-hidden="true"
			size={20}
			strokeWidth={1.8}
			className={className ?? "shrink-0"}
		/>
	);
}
