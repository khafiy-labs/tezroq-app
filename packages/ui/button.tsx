import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";
import { cn } from "./cn";
import { NavIcon } from "./icons";

export const buttonVariants = cva(
	"inline-flex items-center justify-center gap-2 rounded-sm border border-transparent px-4 whitespace-nowrap transition-[background-color,border-color,color,box-shadow,scale] duration-200 ease-out motion-safe:enabled:active:scale-[0.98] motion-reduce:transition-none disabled:cursor-not-allowed disabled:bg-disabled disabled:text-on-disabled aria-busy:cursor-progress",
	{
		variants: {
			variant: {
				primary:
					"bg-(--button-primary,var(--accent)) text-on-accent shadow-card hover:bg-(--button-primary-hover,var(--accent-hover)) active:bg-(--button-primary-active,var(--accent-active))",
				secondary:
					"border-divider bg-panel text-ink shadow-card hover:bg-panel-sunken disabled:border-transparent",
				ghost: "bg-transparent text-link hover:bg-accent-soft",
				danger: "bg-danger text-on-danger",
				"danger-soft":
					"border-danger bg-danger-soft text-danger disabled:border-transparent",
			},
			size: {
				md: "min-h-(--size-control) type-body-strong text-(length:--button-text,15px)",
				sm: "min-h-(--size-control-sm) px-3 type-small font-semibold",
				block: "min-h-(--size-tap) w-full type-body-strong",
			},
		},
		defaultVariants: { variant: "primary", size: "md" },
	},
);

export type ButtonProps = ComponentProps<"button"> &
	VariantProps<typeof buttonVariants>;

/** Action button. One primary button per screen; destructive actions use `danger`. */
export function Button({
	className,
	variant,
	size,
	type = "button",
	...props
}: ButtonProps) {
	return (
		<button
			type={type}
			className={cn(buttonVariants({ variant, size }), className)}
			{...props}
		/>
	);
}

/** Same compact language control in the seller and platform panels. */
export function LanguageButton({
	ru,
	onToggle,
	id,
}: {
	ru: boolean;
	onToggle: () => void;
	id?: string;
}) {
	return (
		<Button
			id={id}
			variant="secondary"
			className="min-h-(--size-tap) px-2.5"
			onClick={onToggle}
			aria-label={ru ? "O‘zbekcha" : "Русский"}
		>
			<NavIcon name="globe" className="hidden size-4 sm:block" />
			<span>{ru ? "UZ" : "RU"}</span>
		</Button>
	);
}
