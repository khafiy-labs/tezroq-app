import { Link, useLocation } from "@tanstack/react-router";
import { groups, menuName, pageGroup, visibleMenuPage } from "./admin";
import { cn } from "./cn";

import { NavIcon } from "./icons";

const primary = ["home", "orders", "create", "customers", "menu"];
export function Navigation({
	compact,
	ru,
	t,
	permissions,
	hidden,
	waiting,
}: {
	compact: boolean;
	ru: boolean;
	t: Record<string, string>;
	permissions?: string[];
	hidden?: string[];
	/** Hides the links until the permissions are known, so they do not move. */
	waiting: boolean;
}) {
	const path = useLocation().pathname;
	function item(key: string) {
		const target = visibleMenuPage(key, permissions, hidden) ?? key;
		const to = key === "home" ? "/" : "/" + target;
		const label = menuName(
			key === "orders" && target === "delivery" ? target : key,
			t,
			ru,
		);
		const classes = cn(
			"group flex min-w-0 items-center justify-center gap-2 rounded-sm max-md:flex-col max-md:gap-0.5 max-md:py-1.5 type-small font-medium text-muted no-underline hover:bg-panel-sunken hover:text-ink aria-[current=page]:bg-accent-soft aria-[current=page]:text-link aria-[current=page]:font-semibold max-md:min-h-(--size-nav-bottom) max-md:aria-[current=page]:bg-transparent md:min-h-9 md:flex-row md:justify-start md:gap-2.5 md:px-2.5 md:py-1.5 md:text-start",
			// Its other tabs have no link here.
			key !== "home" &&
				pageGroup(key).includes(path.split("/")[1]) &&
				"bg-accent-soft font-semibold text-link",
			compact && "md:justify-center",
			waiting && "invisible",
			!primary.includes(key) && "hidden md:flex",
			// The sidebar shows every page, and the pages have their own create buttons.
			["menu", "create"].includes(key) && "md:hidden",
		);
		const content = (
			<>
				<span
					className={cn(
						"max-md:grid max-md:h-8 max-md:w-12 max-md:place-items-center max-md:rounded-full",
						key === "create"
							? "max-md:bg-accent max-md:text-on-accent max-md:group-aria-[current=page]:ring-4 max-md:group-aria-[current=page]:ring-accent-soft"
							: "max-md:group-aria-[current=page]:bg-accent-soft",
					)}
				>
					<NavIcon
						name={key === "orders" && target === "delivery" ? target : key}
						className="size-[18px] shrink-0 group-aria-[current=page]:stroke-[2.2] max-md:size-6"
					/>
				</span>
				<span
					className={cn(
						"max-md:max-w-full max-md:truncate max-md:text-[11px]/4",
						compact && "md:sr-only",
					)}
				>
					{label}
				</span>
			</>
		);
		return (
			<Link
				key={key}
				title={label}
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
			return [
				uz,
				rus,
				all.filter((key) => !!visibleMenuPage(key, permissions, hidden)),
			] as const;
		})
		.filter(([, , keys]) => keys.length);
	return (
		<nav
			aria-label={t.admin}
			className="fixed inset-x-0 bottom-0 z-20 grid auto-cols-fr grid-flow-col border-t border-divider bg-panel pb-[max(env(safe-area-inset-bottom),var(--tg-safe-bottom,0px))] max-md:px-2 md:sticky md:inset-auto md:top-(--bar) md:flex md:h-[calc(100dvh-var(--bar))] md:flex-col md:gap-3 md:border-t-0 md:border-e md:py-3"
		>
			<div className="contents md:flex md:flex-1 md:flex-col md:gap-1 md:overflow-y-auto md:overscroll-contain md:px-2.5 md:[&_a]:shrink-0">
				{sections.map(([uz, rus, keys]) => (
					<div key={uz} className="contents">
						<strong
							className={cn(
								"hidden px-2.5 pt-3 pb-1 type-caption uppercase tracking-wide text-muted md:block",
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
		</nav>
	);
}
