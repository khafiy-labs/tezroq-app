import { useEffect, useRef, useState } from "react";
import { Button } from "./button";
import { controlClass, fieldLabel } from "./components";

const failures: Record<number, [string, string]> = {
	422: ["Email manzilini tekshiring", "Проверьте адрес почты"],
	429: ["So‘rovlar ko‘p. Biroz kuting", "Слишком много запросов. Подождите"],
	0: ["Tarmoq ulanishini tekshiring", "Проверьте соединение"],
};

/**
 * Email login. The link opens the API page /login, which sets the session
 * cookie, so this screen checks the session again when its window gets focus.
 */
export function SignIn({ ru, onReady }: { ru: boolean; onReady: () => void }) {
	const [email, setEmail] = useState("");
	const [sent, setSent] = useState("");
	const [busy, setBusy] = useState(false);
	const [failure, setFailure] = useState<number>();
	const [waiting, setWaiting] = useState(false);
	const i = ru ? 1 : 0;

	async function check() {
		const response = await fetch("/api/v1/stores", {
			cache: "no-store",
		}).catch(() => undefined);
		if (response?.ok) onReady();
		return !!response?.ok;
	}
	const latest = useRef(check);
	latest.current = check;
	useEffect(() => {
		if (!sent) return;
		const focus = () => void latest.current();
		window.addEventListener("focus", focus);
		return () => window.removeEventListener("focus", focus);
	}, [sent]);

	async function send() {
		setBusy(true);
		setFailure(undefined);
		const response = await fetch("/api/v1/auth/email/request", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ email }),
		}).catch(() => undefined);
		setBusy(false);
		setWaiting(false);
		if (response?.ok) setSent(email);
		else setFailure(response?.status ?? 0);
	}

	return (
		<section className="mt-6 max-w-sm">
			<h2 className="m-0 type-heading text-ink">{ru ? "Вход" : "Kirish"}</h2>
			{sent ? (
				<>
					<output className="my-3 block text-muted">
						{ru
							? `Ссылка отправлена на ${sent}. Откройте её в этом браузере, нажмите «Kirish» и вернитесь сюда. Ссылка действует 10 минут.`
							: `Havola ${sent} manziliga yuborildi. Uni shu brauzerda oching, «Kirish» ni bosing va shu oynaga qayting. Havola 10 daqiqa ishlaydi.`}
					</output>
					<div className="flex flex-wrap gap-2">
						<Button
							onClick={async () => {
								setWaiting(false);
								setWaiting(!(await check()));
							}}
						>
							{ru ? "Я вошёл" : "Kirdim"}
						</Button>
						<Button variant="ghost" onClick={() => setSent("")}>
							{ru ? "Другой адрес" : "Boshqa manzil"}
						</Button>
					</div>
					{waiting && (
						<p role="alert" className="type-small text-danger">
							{ru
								? "Вход ещё не выполнен. Сначала откройте ссылку из письма."
								: "Hali kirilmagan. Avval xatdagi havolani oching."}
						</p>
					)}
				</>
			) : (
				<form
					className="mt-2 flex flex-col gap-4"
					onSubmit={(e) => {
						e.preventDefault();
						void send();
					}}
				>
					<label className={fieldLabel}>
						<span className="text-ink">
							{ru ? "Электронная почта" : "Email"}
						</span>
						<input
							className={controlClass}
							type="email"
							name="email"
							autoComplete="email"
							maxLength={254}
							required
							value={email}
							onChange={(e) => setEmail(e.target.value)}
						/>
					</label>
					<Button type="submit" size="block" disabled={busy} aria-busy={busy}>
						{ru ? "Получить ссылку" : "Havola olish"}
					</Button>
					{failure !== undefined && (
						<p role="alert" className="m-0 type-small text-danger">
							{failures[failure]?.[i] ??
								(ru
									? "Письмо не отправлено. Попробуйте позже"
									: "Xat yuborilmadi. Keyinroq urinib ko‘ring")}
						</p>
					)}
				</form>
			)}
		</section>
	);
}
