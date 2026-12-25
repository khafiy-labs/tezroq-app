import { Link } from "@tanstack/react-router";
import { cn } from "@tezroq/ui/cn";
import { NavIcon } from "@tezroq/ui/icons";

export const sections = [
	{
		uz: "Platforma",
		ru: "Платформа",
		items: [
			{ to: "/", icon: "home", uz: "Umumiy", ru: "Обзор" },
			{ to: "/stores", icon: "store", uz: "Do‘konlar", ru: "Магазины" },
		],
	},
	{
		uz: "Tariflar",
		ru: "Тарифы",
		/** Only for an admin with the plan permission. */
		plans: true,
		items: [
			{ to: "/requests", icon: "tasks", uz: "Arizalar", ru: "Заявки" },
			{ to: "/plans", icon: "plan", uz: "Tariflar", ru: "Тарифы" },
		],
	},
] as const;

// Add a real route and an entry here when a new platform module ships.
export function PlatformNav({
	ru,
	plans,
	compact = false,
	onNavigate,
}: {
	ru: boolean;
	plans: boolean;
	compact?: boolean;
	onNavigate?: () => void;
}) {
	const shown = sections.filter((s) => plans || !("plans" in s));
	return (
		<nav
			aria-label={ru ? "Разделы" : "Bo‘limlar"}
			className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-2.5 py-3"
		>
			{shown.map((section) => (
				<div key={section.uz} className="grid gap-1">
					{!compact && (
						<h2 className="m-0 px-2.5 pt-2 pb-1 type-caption font-semibold uppercase tracking-wide text-muted">
							{ru ? section.ru : section.uz}
						</h2>
					)}
					{section.items.map((item) => (
						<Link
							key={item.to}
							to={item.to}
							activeOptions={{ exact: item.to === "/", includeSearch: false }}
							title={ru ? item.ru : item.uz}
							onClick={onNavigate}
							className={cn(
								"flex min-h-(--size-tap) items-center gap-2.5 rounded-sm px-2.5 py-2 type-small font-medium text-muted no-underline hover:bg-panel-sunken hover:text-ink aria-[current=page]:bg-accent-soft aria-[current=page]:font-semibold aria-[current=page]:text-link",
								compact && "justify-center",
							)}
						>
							<NavIcon name={item.icon} className="size-[18px] shrink-0" />
							<span className={compact ? "sr-only" : ""}>
								{ru ? item.ru : item.uz}
							</span>
						</Link>
					))}
				</div>
			))}
		</nav>
	);
}
