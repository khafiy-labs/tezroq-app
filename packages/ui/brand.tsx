import "@tezroq/design-tokens/theme.css";
import symbol from "./assets/selgo-symbol.svg";
import primary from "./assets/selgo-wordmark-primary.svg";
import reverse from "./assets/selgo-wordmark-reverse.svg";
import { cn } from "./cn";

// 28px high is 90px wide, the smallest size at which the wordmark stays legible.
const size = "h-7 w-auto shrink-0";

/** The wordmark. Do not change its size per page. `onBrand` is for an indigo background. */
export function Logo({
	onBrand,
	className,
}: {
	onBrand?: boolean;
	className?: string;
}) {
	if (onBrand)
		return <img src={reverse} alt="Selgo" className={cn(size, className)} />;
	return (
		<>
			<img
				src={primary}
				alt="Selgo"
				className={cn(size, className, "dark:hidden")}
			/>
			<img
				src={reverse}
				alt="Selgo"
				className={cn(size, className, "hidden dark:block")}
			/>
		</>
	);
}

/** The S of the wordmark, for places that are too narrow for the wordmark. */
export function LogoSymbol({ className }: { className?: string }) {
	return (
		<img
			src={symbol}
			alt="Selgo"
			className={cn(size, "dark:brightness-0 dark:invert", className)}
		/>
	);
}
