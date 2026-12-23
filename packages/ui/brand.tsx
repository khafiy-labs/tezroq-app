import "@tezroq/design-tokens/theme.css";
import logoDark from "./assets/tijoratchi-wordmark-reverse.svg";
import logo from "./assets/tijoratchi-wordmark-primary.svg";

/** The wordmark for the current theme. */
export function Logo() {
	return (
		<>
			<img
				src={logo}
				alt="Tijoratchi"
				className="h-auto w-26.5 md:w-36 dark:hidden"
			/>
			<img
				src={logoDark}
				alt="Tijoratchi"
				className="hidden h-auto w-26.5 md:w-36 dark:block"
			/>
		</>
	);
}
