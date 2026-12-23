import { Check, Link2 } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "./button";
import { cn } from "./cn";
import { controlClass } from "./components";

/** Share only a published product URL supplied by the store's Mini App settings. */
export function ProductShare({
	href,
	ru,
	name,
	compact = false,
}: {
	href: string;
	ru: boolean;
	name: string;
	compact?: boolean;
}) {
	const [copied, setCopied] = useState("");
	const dialog = useRef<HTMLDialogElement>(null);
	const field = useRef<HTMLInputElement>(null);
	const done = !!href && copied === href;
	if (!href) return null;
	const label = ru
		? "Скопировать ссылку на товар"
		: "Mahsulot havolasini nusxalash";
	const success = ru ? "Ссылка скопирована" : "Havola nusxalandi";
	async function copy() {
		try {
			await navigator.clipboard.writeText(href);
			setCopied(href);
		} catch {
			setCopied("");
			if (!dialog.current?.open) dialog.current?.showModal();
			field.current?.select();
		}
	}
	return (
		<>
			<Button
				type="button"
				variant="secondary"
				size="sm"
				aria-label={label + (name ? ": " + name : "")}
				title={done ? success : label}
				onClick={() => void copy()}
				className={cn("min-h-(--size-tap)", compact && "w-(--size-tap) p-0")}
			>
				{done ? (
					<Check size={16} aria-hidden="true" />
				) : (
					<Link2 size={16} aria-hidden="true" />
				)}
				{!compact && (
					<span className="max-sm:sr-only">
						{done ? success : ru ? "Ссылка" : "Havola"}
					</span>
				)}
			</Button>
			<output className="sr-only">{done ? success : ""}</output>
			<dialog
				ref={dialog}
				aria-label={label}
				className="fixed m-auto grid w-[min(440px,calc(100%-32px))] max-w-none gap-3 rounded-md border border-divider bg-panel p-4 text-ink shadow-pop backdrop:bg-black/40 not-open:hidden"
			>
				<h2 className="m-0 type-heading">{label}</h2>
				<p className="m-0 type-small text-muted">
					{ru ? "Скопируйте ссылку вручную." : "Havolani qo‘lda nusxalang."}
				</p>
				<input
					ref={field}
					className={controlClass}
					aria-label={ru ? "Ссылка" : "Havola"}
					readOnly
					value={href}
					onFocus={(e) => e.currentTarget.select()}
				/>
				<Button
					type="button"
					variant="secondary"
					onClick={() => dialog.current?.close()}
				>
					{ru ? "Закрыть" : "Yopish"}
				</Button>
			</dialog>
		</>
	);
}
