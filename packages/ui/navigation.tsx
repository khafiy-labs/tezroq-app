import { Link } from "@tanstack/react-router";
import { groups } from "./admin";
import { cn } from "./cn";

const symbols: Record<string, string> = {
	globe:
		"M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM2 12h20M12 2c-5 5-5 15 0 20 5-5 5-15 0-20Z",
	moon: "M21 14A9.5 9.5 0 0 1 10 3a9.5 9.5 0 1 0 11 11Z",
	sun: "M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5",
	home: "M3 10 12 3l9 7v11h-6v-7H9v7H3Z",
	orders: "M5 3h14v18l-3-2-4 2-4-2-3 2ZM9 8h6m-6 5h4",
	create: "M5 12h14M12 5v14",
	products: "M3 7l9-5 9 5v10l-9 5-9-5ZM3 7l9 5 9-5m-9 5v10",
	menu: "M3 6h18M3 12h18M3 18h18",
	inventory: "M3 21V8l9-5 9 5v13H3Zm5 0V11h8v10m-8-5h8",
	customers:
		"M4 21v-2a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v2M16 6a4 4 0 1 1-8 0 4 4 0 1 1 8 0",
	delivery:
		"M2 5h13v12H8m-4 0H2V5m13 4h4l3 4v4h-2m-5 0h1M8 18a2 2 0 1 1-4 0 2 2 0 1 1 4 0m12 0a2 2 0 1 1-4 0 2 2 0 1 1 4 0",
	finance: "M3 5h18v14H3ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
	reports: "M4 3v17h17M8 15l4-6 4 3 5-8",
	design: "M4 20l5-1L21 7l-4-4L5 15Z M14 6l4 4",
	catalog: "M3 3h7v7H3ZM14 3h7v7h-7ZM3 14h7v7H3ZM14 14h7v7h-7Z",
	cart: "M4 7h16l1 14H3ZM8 9V6a4 4 0 1 1 8 0v3",
};
export function NavIcon({ name }: { name: string }) {
	return (
		<svg
			aria-hidden="true"
			width="20"
			height="20"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.8"
			strokeLinecap="round"
			strokeLinejoin="round"
			className="shrink-0"
		>
			<path d={symbols[name] ?? "M4 5h16v14H4ZM8 10h8m-8 4h4"} />
		</svg>
	);
}
const primary = ["home", "orders", "create", "products", "menu"];
export function Navigation({
	admin,
	ru,
	t,
	backTo,
}: {
	admin: boolean;
	ru: boolean;
	t: Record<string, string>;
	backTo?: string;
}) {
	function item(key: string) {
		const to = key === "home" || key === "catalog" ? "/" : "/" + key;
		const classes = cn(
			"flex min-w-0 items-center gap-2 rounded-sm type-small font-semibold text-muted no-underline hover:bg-panel-sunken hover:text-ink aria-[current=page]:bg-accent-soft aria-[current=page]:text-link",
			admin
				? "flex-col justify-center gap-1.5 px-0.5 py-2.5 text-center type-caption max-[380px]:tracking-tight max-[350px]:px-0 max-[350px]:text-[0.6875rem] [overflow-wrap:anywhere] md:flex-row md:justify-start md:gap-3 md:px-3 md:py-2.5 md:text-start md:type-body"
				: "flex-1 justify-center px-3 py-3",
			admin && !primary.includes(key) && "hidden md:flex",
			key === "create" &&
				"md:order-first md:mb-3 md:justify-center md:bg-accent md:text-on-accent md:hover:bg-accent-hover",
		);
		const content = (
			<>
				<span
					className={cn(
						key === "create" &&
							"rounded-full bg-accent p-1 text-on-accent md:bg-transparent md:p-0 md:text-inherit",
					)}
				>
					<NavIcon name={key} />
				</span>
				{t[key]}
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
				to={to}
				activeOptions={{ exact: true, includeSearch: false }}
				className={classes}
			>
				{content}
			</Link>
		);
	}
	return (
		<nav
			aria-label={admin ? t.admin : t.storefront}
			className={cn(
				"fixed inset-x-0 bottom-0 z-20 border-t border-divider bg-panel pb-[max(env(safe-area-inset-bottom),var(--tg-safe-bottom,0px))]",
				admin
					? "grid grid-cols-[1fr_1.25fr_1fr_1.25fr_0.9fr] md:sticky md:top-0 md:flex md:max-h-dvh md:flex-col md:gap-1 md:overflow-y-auto md:rounded-md md:border md:p-3"
					: "flex gap-2 px-2 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom),var(--tg-safe-bottom,0px))] md:static md:mb-4 md:rounded-md md:border md:p-1",
			)}
		>
			{admin ? (
				<>
					{groups.map(([uz, rus, keys]) => (
						<div key={uz} className="contents">
							<strong className="hidden px-3 pt-3 pb-1 type-caption text-muted uppercase md:block">
								{ru ? rus : uz}
							</strong>
							{keys.flatMap((key) =>
								key === "orders" ? [item(key), item("create")] : [item(key)],
							)}
						</div>
					))}
					{item("menu")}
				</>
			) : (
				["catalog", "cart"].map(item)
			)}
		</nav>
	);
}
