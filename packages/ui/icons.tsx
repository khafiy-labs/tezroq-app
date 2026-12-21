import {
	type LucideIcon,
	CircleDashed,
	LayoutDashboard,
	ClipboardList,
	Plus,
	Package,
	Menu,
	Warehouse,
	CalendarClock,
	UsersRound,
	MapPin,
	Truck,
	Wallet,
	ArrowLeftRight,
	Undo2,
	ChartNoAxesCombined,
	Palette,
	ContactRound,
	Blocks,
	Settings2,
	CreditCard,
	LayoutGrid,
	ShoppingBag,
	PanelLeftClose,
	PanelLeftOpen,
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
} from "lucide-react";
const icons: Record<string, LucideIcon> = {
	home: LayoutDashboard,
	orders: ClipboardList,
	create: Plus,
	products: Package,
	menu: Menu,
	inventory: Warehouse,
	reservations: CalendarClock,
	customers: UsersRound,
	addresses: MapPin,
	delivery: Truck,
	finance: Wallet,
	transactions: ArrowLeftRight,
	refunds: Undo2,
	reports: ChartNoAxesCombined,
	design: Palette,
	staff: ContactRound,
	integrations: Blocks,
	settings: Settings2,
	plan: CreditCard,
	catalog: LayoutGrid,
	cart: ShoppingBag,
	panel: PanelLeftClose,
	expand: PanelLeftOpen,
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
};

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
