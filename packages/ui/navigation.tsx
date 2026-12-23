import { Link, useLocation } from "@tanstack/react-router";
import { canOpen, groups, settingsPages } from "./admin";
import { cn } from "./cn";

import { NavIcon } from "./icons";
const primary = ["home", "orders", "create", "customers", "menu"];
export function Navigation({
	admin,
	compact,
	onToggle,
	ru,
	t,
	backTo,
	permissions,
	waiting,
}: {
	admin: boolean;
	compact: boolean;
	onToggle: () => void;
	ru: boolean;
	t: Record<string, string>;
	backTo?: string;
	permissions?: string[];
	/** Hides the links until the permissions are known, so they do not move. */
	waiting: boolean;
}) {
	const path = useLocation().pathname;
	function item(key: string) {
		const to = key === "home" || key === "catalog" ? "/" : "/" + key;
		const classes = cn(
			"group flex min-w-0 items-center gap-2 rounded-sm type-small font-medium text-muted no-underline hover:bg-panel-sunken hover:text-ink aria-[current=page]:bg-accent-soft aria-[current=page]:text-link aria-[current=page]:font-semibold",
			admin
				? "justify-center max-md:min-h-(--size-nav-bottom) max-md:aria-[current=page]:bg-transparent md:flex-row md:justify-start md:gap-3 md:px-3 md:py-1.5 md:pointer-coarse:py-2 md:text-start md:type-small"
				: "flex-1 justify-center px-3 py-3 max-md:min-h-(--size-tap)",
			!admin &&
				((key === "cart" && ["/checkout", "/confirm"].includes(path)) ||
					(key === "history" && path === "/status")) &&
				"bg-accent-soft text-link",
			// Its other tabs have no link here.
			admin &&
				key === "settings" &&
				settingsPages.includes(path.slice(1)) &&
				"bg-accent-soft font-semibold text-link",
			compact && "md:justify-center",
			waiting && "invisible",
			admin && !primary.includes(key) && "hidden md:flex",
			// The sidebar shows every page, and the pages have their own create buttons.
			["menu", "create"].includes(key) && "md:hidden",
		);
		const content = (
			<>
				<span
					className={cn(
						admin &&
							"max-md:grid max-md:size-(--size-tap) max-md:place-items-center max-md:rounded-full",
						key === "create"
							? "max-md:bg-accent max-md:text-on-accent max-md:group-aria-[current=page]:ring-4 max-md:group-aria-[current=page]:ring-accent-soft"
							: admin && "max-md:group-aria-[current=page]:bg-accent-soft",
					)}
				>
					<NavIcon
						name={key}
						className={cn(
							"size-5 shrink-0 group-aria-[current=page]:stroke-[2.2]",
							admin ? "max-md:size-6" : "max-md:size-[22px]",
						)}
					/>
				</span>
				<span className={cn("max-md:sr-only", compact && "md:sr-only")}>
					{t[key]}
				</span>
			</>
		);
		if (key === "catalog" && backTo)
			return (
				<a key={key} href={backTo} className={classes}>
					{content}
				</a>
			);
		return (
			<Link
				key={key}
				title={t[key]}
				to={to}
				activeOptions={{ exact: to === "/", includeSearch: false }}
				className={classes}
			>
				{content}
			</Link>
		);
	}
	const sections = groups
		.map(([uz, rus, keys]) => {
			const all: string[] = keys.flatMap((key) =>
				key === "orders" ? [key, "create"] : [key],
			);
			return [uz, rus, all.filter((key) => canOpen(key, permissions))] as const;
		})
		.filter(([, , keys]) => keys.length);
	return (
		<nav
			aria-label={admin ? t.admin : t.storefront}
			className={cn(
				"fixed inset-x-0 bottom-0 z-20 border-t border-divider bg-panel pb-[max(env(safe-area-inset-bottom),var(--tg-safe-bottom,0px))]",
				admin
					? "grid auto-cols-fr grid-flow-col max-md:px-2 md:sticky md:inset-auto md:top-(--bar) md:flex md:h-[calc(100dvh-var(--bar))] md:flex-col md:gap-3 md:border-t-0 md:border-e md:py-3"
					: "flex gap-2 pl-[calc(var(--tg-safe-left,0px)+0.5rem)] pr-[calc(var(--tg-safe-right,0px)+0.5rem)] pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom),var(--tg-safe-bottom,0px))] md:static md:mb-4 md:rounded-md md:border md:p-1",
			)}
		>
			{admin ? (
				<>
					<div className="contents md:flex md:flex-1 md:flex-col md:gap-0.5 md:overflow-y-auto md:overscroll-contain md:px-3 md:[&_a]:shrink-0">
						{sections.map(([uz, rus, keys]) => (
							<div key={uz} className="contents">
								<strong
									className={cn(
										"hidden px-3 pt-2 pb-0.5 type-caption text-muted md:block",
										compact && "md:hidden",
										waiting && "invisible",
									)}
								>
									{ru ? rus : uz}
								</strong>
								{keys.map(item)}
							</div>
						))}
						{item("menu")}
					</div>
					<button
						type="button"
						aria-pressed={compact}
						aria-label={ru ? "Свернуть меню" : "Menyuni ixchamlash"}
						onClick={onToggle}
						className="mx-3 hidden shrink-0 items-center justify-center gap-2 rounded-sm border border-divider bg-panel py-2 type-small text-muted hover:bg-panel-sunken md:flex"
					>
						<NavIcon name={compact ? "expand" : "panel"} />
						{!compact && (ru ? "Свернуть" : "Ixchamlash")}
					</button>
				</>
			) : (
				["catalog", "cart", "history"].map(item)
			)}
		</nav>
	);
}
