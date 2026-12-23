import { Dialog } from "@base-ui/react/dialog";
import { useState, type ReactElement, type ReactNode } from "react";
import { Button, buttonVariants } from "./button";
import { mayLeave } from "./leave";
import { LinkedProviders } from "./providers";
import { signOut } from "./session";

export function Account({
	ru,
	platform,
	trigger,
	children,
}: {
	ru: boolean;
	/** Path of the platform panel, for a platform admin. */
	platform?: string;
	trigger: ReactElement;
	children: ReactNode;
}) {
	const [busy, setBusy] = useState(false);
	const [failed, setFailed] = useState(false);
	async function leave(everywhere: boolean) {
		if (!(await mayLeave())) return;
		setBusy(true);
		setFailed(false);
		const done = await signOut(everywhere);
		setBusy(false);
		setFailed(!done);
	}
	return (
		<Dialog.Root onOpenChange={() => setFailed(false)}>
			<Dialog.Trigger render={trigger}>{children}</Dialog.Trigger>
			<Dialog.Portal>
				<Dialog.Backdrop className="fixed inset-0 z-40 bg-scrim" />
				<Dialog.Popup className="fixed top-1/2 left-1/2 z-50 flex w-[min(calc(100%-2rem),22rem)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-md bg-panel-raised p-5 text-ink shadow-pop">
					<Dialog.Title className="m-0 type-heading text-ink">
						{ru ? "Аккаунт" : "Hisob"}
					</Dialog.Title>
					<LinkedProviders ru={ru} />
					{platform && (
						<a
							href={platform}
							className={buttonVariants({
								variant: "secondary",
								size: "block",
							})}
						>
							{ru ? "Панель суперадмина" : "Superadmin panel"}
						</a>
					)}
					<Button size="block" disabled={busy} onClick={() => leave(false)}>
						{ru ? "Выйти" : "Chiqish"}
					</Button>
					<Button
						variant="secondary"
						size="block"
						disabled={busy}
						onClick={() => leave(true)}
					>
						{ru ? "Выйти на всех устройствах" : "Barcha qurilmalardan chiqish"}
					</Button>
					{failed && (
						<p role="alert" className="m-0 type-small text-danger">
							{ru
								? "Не удалось выйти. Повторите попытку"
								: "Chiqib bo‘lmadi. Qayta urinib ko‘ring"}
						</p>
					)}
					<Dialog.Close render={<Button variant="ghost" size="block" />}>
						{ru ? "Отмена" : "Bekor qilish"}
					</Dialog.Close>
				</Dialog.Popup>
			</Dialog.Portal>
		</Dialog.Root>
	);
}
