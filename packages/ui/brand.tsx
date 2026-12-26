import "@tezroq/design-tokens/theme.css";
import full from "./assets/selgo-full.svg";
import fullWhite from "./assets/selgo-full-white.svg";
import halo from "./assets/selgo-mark-halo.svg";
import symbol from "./assets/selgo-symbol.svg";
import symbolWhite from "./assets/selgo-symbol-white.svg";
import primary from "./assets/selgo-wordmark-primary.svg";
import reverse from "./assets/selgo-wordmark-reverse.svg";
import { cn } from "./cn";

// Use the original optical sizes. The compact wordmark needs at least 90px.
const marks = {
	compact: [primary, reverse, "h-7"],
	full: [full, fullWhite, "h-9"],
	symbol: [symbol, symbolWhite, "h-7"],
} as const;

export function Logo({
	variant = "compact",
	onBrand,
	className,
}: {
	variant?: keyof typeof marks | "decoration";
	onBrand?: boolean;
	className?: string;
}) {
	if (variant === "decoration")
		return (
			<span
				aria-hidden="true"
				className={cn("block aspect-square shrink-0 bg-current", className)}
				style={{ mask: `url("${halo}") center / contain no-repeat` }}
			/>
		);
	const [light, dark, height] = marks[variant];
	const size = cn("inline-flex shrink-0", height, className);
	if (onBrand)
		return <img src={dark} alt="Selgo" className={cn(size, "w-auto")} />;
	return (
		<span className={size}>
			<img src={light} alt="Selgo" className="h-full w-auto dark:hidden" />
			<img src={dark} alt="Selgo" className="hidden h-full w-auto dark:block" />
		</span>
	);
}
