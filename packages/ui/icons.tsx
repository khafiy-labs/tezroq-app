const symbols: Record<string, string> = {
	reservations: "M12 7v5l3 2M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0",
	addresses:
		"M20 10q0 5-8 12-8-7-8-12a8 8 0 0 1 16 0ZM15 10a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
	transactions: "M3 7h17l-4-4M21 17H4l4 4",
	refunds: "M4 9h11a6 6 0 1 1 0 12h-3M9 4 4 9l5 5",
	staff: "M3 21a7 7 0 0 1 14 0M14 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M19 7v6m-3-3h6",
	integrations: "M8 3v5m8-5v5M5 8h14v3a7 7 0 0 1-14 0ZM12 18v4",
	settings:
		"M3 6h4m4 0h10M3 18h10m4 0h4M11 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0Zm6 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z",
	plan: "M3 5h18v14H3ZM3 10h18M7 15h4",
	panel: "M3 4h18v16H3ZM9 4v16",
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
