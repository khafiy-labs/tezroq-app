import { useRouter } from "@tanstack/react-router";
import { ArrowRight, Check, Mail, MailCheck } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import logo from "./assets/tijoratchi-wordmark-reverse.svg";
import pattern from "./assets/tijoratchi-pattern.svg";
import symbol from "./assets/tijoratchi-symbol.svg";
import { Button } from "./button";
import { cn } from "./cn";
import { controlClass, fieldLabel } from "./components";
import { ProviderButtons, useProviders } from "./providers";
import { request, takePage } from "./session";

const failures: Record<number, [string, string]> = {
	422: [
		"Email manzilini tekshiring. U ism@example.com ko‘rinishida bo‘ladi.",
		"Проверьте адрес почты. Он выглядит так: name@example.com.",
	],
	429: [
		"Juda ko‘p urinish bo‘ldi. Biroz kutib, qayta urining.",
		"Слишком много попыток. Подождите немного и повторите.",
	],
	0: [
		"Javob kelmadi. Internetni tekshirib, qayta urining.",
		"Нет ответа. Проверьте интернет и повторите.",
	],
};

/** The API adds one of these codes to the URL when a provider login fails. */
const providerFailures: Record<string, [string, string]> = {
	cancelled: [
		"Kirish to‘xtatildi. Qayta urinib ko‘ring.",
		"Вход прерван. Повторите попытку.",
	],
	expired: [
		"Kirish vaqti tugadi. Qayta urinib ko‘ring.",
		"Время входа истекло. Повторите попытку.",
	],
	limit: [
		"Juda ko‘p urinish bo‘ldi. Biroz kutib, qayta urining.",
		"Слишком много попыток. Подождите немного и повторите.",
	],
	taken: [
		"Bu hisob boshqa foydalanuvchiga ulangan. Boshqa hisobni tanlang.",
		"Этот аккаунт привязан к другому пользователю. Выберите другой.",
	],
	email: [
		"Google bu emailni tasdiqlamadi. Email havolasi bilan kiring, keyin Google’ni hisob oynasida ulang.",
		"Google не подтвердил эту почту. Войдите по ссылке из письма, затем подключите Google в окне аккаунта.",
	],
	failed: [
		"Kirib bo‘lmadi. Qayta urinib ko‘ring.",
		"Не удалось войти. Повторите попытку.",
	],
};

/**
 * Email login. The link opens the API page /login, which sets the session
 * cookie, so this screen checks the session again when its window gets focus.
 */
function EmailSignIn({ ru, onReady }: { ru: boolean; onReady: () => void }) {
	const [email, setEmail] = useState("");
	const [sent, setSent] = useState("");
	const [busy, setBusy] = useState(false);
	const [failure, setFailure] = useState<number>();
	const [waiting, setWaiting] = useState(false);
	const i = ru ? 1 : 0;

	async function check() {
		const ready = await request("stores").then(
			() => true,
			() => false,
		);
		if (ready) onReady();
		return ready;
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

	if (sent)
		return (
			<div className="grid justify-items-start gap-4">
				<span className="grid size-12 place-items-center rounded-full bg-success-soft text-success">
					<MailCheck aria-hidden="true" strokeWidth={1.8} className="size-6" />
				</span>
				<output className="block text-ink">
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
					<p role="alert" className="m-0 type-small text-danger">
						{ru
							? "Вход ещё не выполнен. Сначала откройте ссылку из письма."
							: "Hali kirilmagan. Avval xatdagi havolani oching."}
					</p>
				)}
			</div>
		);
	return (
		<form
			className="flex flex-col gap-4"
			onSubmit={(e) => {
				e.preventDefault();
				void send();
			}}
		>
			<label className={fieldLabel}>
				<span className="text-ink">{ru ? "Электронная почта" : "Email"}</span>
				<span className="relative mt-1.5 block">
					<Mail
						aria-hidden="true"
						strokeWidth={1.8}
						className="pointer-events-none absolute start-3.5 top-1/2 size-5 -translate-y-1/2 text-muted"
					/>
					<input
						className={cn(controlClass, "mt-0 min-h-12 ps-11")}
						placeholder={ru ? "name@example.com" : "ism@example.com"}
						type="email"
						name="email"
						autoComplete="email"
						maxLength={254}
						required
						value={email}
						onChange={(e) => setEmail(e.target.value)}
					/>
				</span>
			</label>
			<Button
				type="submit"
				size="block"
				className="min-h-12"
				disabled={busy}
				aria-busy={busy}
			>
				{ru ? "Получить ссылку" : "Havola olish"}
				<ArrowRight aria-hidden="true" className="size-5" />
			</Button>
			{failure !== undefined && (
				<p role="alert" className="m-0 type-small text-danger">
					{failures[failure]?.[i] ??
						(ru
							? "Письмо не отправлено. Повторите чуть позже."
							: "Xat yuborilmadi. Birozdan keyin qayta urining.")}
				</p>
			)}
			<p className="m-0 type-small text-muted">
				{ru
					? "Пароль не нужен. Мы отправим ссылку для входа, она действует 10 минут."
					: "Parol kerak emas. Kirish havolasini yuboramiz, u 10 daqiqa ishlaydi."}
			</p>
		</form>
	);
}

export function SignInPage({
	ru,
	ready,
	checking,
	onSignedIn,
	children,
}: {
	ru: boolean;
	/** The session is active. */
	ready: boolean;
	checking: boolean;
	onSignedIn: () => void;
	children: ReactNode;
}) {
	const router = useRouter();
	const providers = useProviders();
	const [code, setCode] = useState(() =>
		new URLSearchParams(location.search).get("error"),
	);
	const failure =
		code && (providerFailures[code] ?? providerFailures.failed)[ru ? 1 : 0];
	const leave = () => router.history.replace(takePage());
	const latest = useRef(leave);
	latest.current = leave;
	const done = ready && !failure;
	useEffect(() => {
		if (done) latest.current();
	}, [done]);
	const items = providers.data ?? [];

	return (
		<div className="grid min-h-dvh grid-rows-[auto_1fr] bg-canvas lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] lg:grid-rows-1">
			<aside
				className="flex min-w-0 flex-col bg-gray-950 px-5 pt-[calc(var(--tg-safe-top,0px)+0.875rem)] pb-3.5 text-white lg:px-14 lg:py-12"
				style={{ backgroundImage: `url("${pattern}")` }}
			>
				<img
					src={logo}
					alt="Tijoratchi"
					className="h-auto w-36 self-start lg:w-64"
				/>
				<div className="my-auto hidden lg:block">
					<p className="m-0 font-display text-5xl leading-[1.08]">
						{ru ? "От чата" : "Chatdan"}
						<span className="block text-orange-500">
							{ru ? "до заказа." : "buyurtmagacha."}
						</span>
					</p>
					<p className="mt-5 max-w-md text-lg text-gray-200">
						{ru
							? "Витрина, заказы, склад и учёт в одном месте."
							: "Vitrina, buyurtmalar, ombor va hisob bir joyda."}
					</p>
				</div>
			</aside>
			<main className="relative isolate grid min-w-0 grid-rows-[auto_1fr] gap-6 overflow-hidden px-4 pt-4 pb-10 lg:px-6">
				<div
					aria-hidden="true"
					className="absolute inset-0 -z-10 bg-radial-[at_100%_100%] from-accent-soft to-transparent to-60%"
				/>
				<div
					aria-hidden="true"
					className="absolute inset-0 -z-10 bg-ink opacity-40"
					style={{
						maskImage: `url("${pattern}"), radial-gradient(circle at 50% 50%, transparent 20rem, #000 42rem)`,
						maskComposite: "intersect",
					}}
				/>
				<div className="flex justify-end gap-3">{children}</div>
				<div className="mx-auto grid w-full max-w-110 content-start gap-6 lg:content-center">
					<div className="grid gap-5 rounded-lg border border-divider bg-panel p-5 shadow-pop sm:p-8">
						<img src={symbol} alt="" className="hidden size-11 lg:block" />
						<div>
							<h1 className="m-0 type-title-lg text-ink">
								{ru ? "Добро пожаловать" : "Xush kelibsiz"}
							</h1>
							<p className="mt-1.5 mb-0 text-muted">
								{ru
									? "Войдите, чтобы управлять магазином. При первом входе аккаунт создаётся сам."
									: "Do‘konni boshqarish uchun kiring. Birinchi kirishda hisob o‘zi ochiladi."}
							</p>
						</div>
						{failure && (
							<p
								role="alert"
								className="m-0 rounded-sm bg-danger-soft px-3.5 py-2.5 type-small text-danger"
							>
								{failure}
							</p>
						)}
						{ready ? (
							failure && (
								<Button size="block" onClick={leave}>
									{ru
										? "Вернуться в панель управления"
										: "Boshqaruv paneliga qaytish"}
								</Button>
							)
						) : checking || providers.isPending ? (
							<output className="text-muted">
								{ru ? "Проверяем вход…" : "Kirish tekshirilmoqda…"}
							</output>
						) : (
							<>
								{!!items.length && (
									<>
										<ProviderButtons items={items} ru={ru} />
										<div className="flex items-center gap-3 type-small text-muted before:h-px before:flex-1 before:bg-divider after:h-px after:flex-1 after:bg-divider">
											{ru
												? "или по ссылке из письма"
												: "yoki email havolasi bilan"}
										</div>
									</>
								)}
								<EmailSignIn
									ru={ru}
									onReady={() => {
										setCode(null);
										onSignedIn();
									}}
								/>
							</>
						)}
					</div>
					<ul className="m-0 flex list-none flex-wrap justify-center gap-x-4 gap-y-2 p-0 type-small text-muted">
						{(ru
							? ["Без пароля", "Несколько магазинов", "Работает в Telegram"]
							: ["Parolsiz kirish", "Bir nechta do‘kon", "Telegramda ishlaydi"]
						).map((text) => (
							<li key={text} className="flex items-center gap-1.5">
								<Check aria-hidden="true" className="size-4 text-link" />
								{text}
							</li>
						))}
					</ul>
				</div>
			</main>
		</div>
	);
}
