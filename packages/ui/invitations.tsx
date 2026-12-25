import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { Account } from "./account";
import { Button } from "./button";
import { controlClass, fieldLabel, Select } from "./components";
import { limitText, refusalOf } from "./plan-limit";
import { ApiError, request } from "./session";

export type Invitation = {
	id: string;
	email: string;
	role: string;
	expires_at: string;
	token?: string;
	email_sent?: boolean;
};
const roles = ["seller", "warehouse", "finance", "courier"];
const branched = ["seller", "warehouse"];
const failures: Record<string, [string, string]> = {
	ALREADY_MEMBER: [
		"Bu email do‘konda allaqachon bor",
		"Этот адрес уже есть в магазине",
	],
	INVITATION_PENDING: [
		"Bu emailga ochiq taklif bor. Avval uni bekor qiling",
		"Для этого адреса уже есть приглашение. Сначала отмените его",
	],
	STAFF_LIMIT: [
		"Do‘konda xodimlar uchun joy qolmagan. Do‘kon egasiga ayting",
		"В магазине нет места для сотрудников. Сообщите владельцу",
	],
	INVITATION_LIMIT: [
		"Bugungi takliflar limiti tugadi",
		"Лимит приглашений на сегодня исчерпан",
	],
	INVALID_STAFF: [
		"Email, rol va filialni tekshiring",
		"Проверьте адрес, роль и филиал",
	],
	FORBIDDEN: [
		"Taklif uchun ruxsat yo‘q. Rol va tarifni tekshiring",
		"Нет доступа к приглашениям. Проверьте роль и тариф",
	],
	STORE_LIMIT: [
		"Bu hisobda o‘z do‘koni bor. Bitta hisob faqat bitta do‘kon egasi bo‘la oladi",
		"У этого аккаунта уже есть свой магазин. Один аккаунт может владеть только одним магазином",
	],
	INVITATION_NOT_FOUND: [
		"Taklif yaroqsiz, eskirgan yoki boshqa emailga yuborilgan. Taklif kelgan email bilan kiring",
		"Приглашение недействительно, устарело или отправлено на другой адрес. Войдите с адресом, на который оно пришло",
	],
};
function reason(error: Error, ru: boolean) {
	const refusal = refusalOf(error);
	if (refusal) return limitText(refusal, ru);
	const known = error instanceof ApiError && failures[error.code ?? ""];
	if (known) return known[ru ? 1 : 0];
	return ru
		? "Не получилось. Повторите попытку"
		: "Bajarilmadi. Qayta urinib ko‘ring";
}
const json = { "Content-Type": "application/json" };
const panel = "rounded-md border border-divider bg-panel shadow-card p-4";

export function Invitations({
	items,
	permissions,
	ru,
	label,
	refresh,
}: {
	items: Invitation[];
	permissions: string[];
	ru: boolean;
	label: (role: string) => string;
	refresh: () => void;
}) {
	const [email, setEmail] = useState("");
	const [role, setRole] = useState("seller");
	const [chosen, setChosen] = useState<string[]>([]);
	const [copied, setCopied] = useState(false);
	const scoped = branched.includes(role);
	const branches = useQuery({
		queryKey: ["branches"],
		retry: false,
		gcTime: 0,
		queryFn: ({ signal }) =>
			request<{ branches?: { id: string; name: string }[] }>("branches", {
				signal,
			}),
	});
	const places = branches.data?.branches ?? [];
	// There is nothing to choose in a store with one branch.
	const only = places.length === 1;
	const selected = only ? [places[0].id] : chosen;
	const invite = useMutation({
		mutationFn: () =>
			request<Invitation>("staff/invitations", {
				method: "POST",
				headers: json,
				body: JSON.stringify({
					email: email.trim().toLowerCase(),
					role,
					branch_ids: scoped ? selected : [],
				}),
			}),
		onSuccess: () => {
			setEmail("");
			setCopied(false);
			refresh();
		},
	});
	const revoke = useMutation({
		mutationFn: (id: string) =>
			request("staff/invitations/" + encodeURIComponent(id), {
				method: "DELETE",
			}),
		onSuccess: refresh,
	});
	const created = invite.data;
	const link =
		created?.token &&
		location.origin + import.meta.env.BASE_URL + "invite#" + created.token;
	const error = invite.error ?? branches.error ?? revoke.error;
	return (
		<section className={panel + " grid gap-4"}>
			<strong className="type-heading">
				{ru ? "Пригласить сотрудника" : "Xodim taklif qilish"}
			</strong>
			<form
				className="grid items-end gap-4 md:grid-cols-[minmax(0,1fr)_14rem_auto]"
				onSubmit={(e) => {
					e.preventDefault();
					invite.mutate();
				}}
			>
				<label className={fieldLabel}>
					<span className="text-ink">{ru ? "Электронная почта" : "Email"}</span>
					<input
						className={controlClass}
						type="email"
						maxLength={254}
						required
						value={email}
						onChange={(e) => setEmail(e.target.value)}
					/>
				</label>
				<label className={fieldLabel} htmlFor="invite-role">
					<span className="mb-1.5 text-ink">{ru ? "Роль" : "Rol"}</span>
					<Select
						id="invite-role"
						value={role}
						onChange={(e) => setRole(e.target.value)}
					>
						{(permissions.includes("role.manage")
							? [...roles, "admin", "owner"]
							: roles
						).map((value) => (
							<option key={value} value={value}>
								{label(value)}
							</option>
						))}
					</Select>
				</label>
				<Button
					type="submit"
					disabled={invite.isPending || (scoped && !selected.length)}
					aria-busy={invite.isPending}
				>
					{ru ? "Пригласить" : "Taklif qilish"}
				</Button>
				{scoped && !only && (
					<fieldset className="m-0 flex flex-wrap gap-4 border-0 p-0 md:col-span-full">
						<legend className="mb-2 p-0 type-small font-semibold">
							{ru ? "Филиалы (минимум один)" : "Filiallar (kamida bitta)"}
						</legend>
						{places.map((branch) => (
							<label
								key={branch.id}
								className="flex items-center gap-2 type-small"
							>
								<input
									type="checkbox"
									className="size-4.5 accent-accent"
									checked={chosen.includes(branch.id)}
									onChange={(e) =>
										setChosen(
											e.target.checked
												? [...chosen, branch.id]
												: chosen.filter((id) => id !== branch.id),
										)
									}
								/>
								{branch.name}
							</label>
						))}
					</fieldset>
				)}
			</form>
			{error && (
				<p role="alert" className="m-0 type-small text-danger">
					{reason(error, ru)}
				</p>
			)}
			{created && link && (
				<div className="grid gap-2">
					<output className="type-small">
						{created.email_sent
							? ru
								? `Приглашение отправлено на ${created.email}.`
								: `Taklif ${created.email} manziliga yuborildi.`
							: ru
								? `Письмо для ${created.email} не отправлено. Передайте ссылку сами.`
								: `${created.email} manziliga xat yuborilmadi. Havolani o‘zingiz yuboring.`}
					</output>
					<div className="flex gap-2">
						<input
							className={controlClass + " mt-0"}
							readOnly
							aria-label={ru ? "Ссылка приглашения" : "Taklif havolasi"}
							value={link}
							onFocus={(e) => e.target.select()}
						/>
						<Button
							variant="secondary"
							onClick={async () => {
								await navigator.clipboard?.writeText(link);
								setCopied(true);
							}}
						>
							{copied
								? ru
									? "Скопировано"
									: "Nusxalandi"
								: ru
									? "Копировать"
									: "Nusxalash"}
						</Button>
					</div>
				</div>
			)}
			{!!items.length && (
				<ul className="m-0 list-none p-0">
					{items.map((item) => (
						<li
							key={item.id}
							className="flex flex-wrap items-center gap-3 border-t border-divider py-3 type-small"
						>
							<span className="me-auto min-w-0">
								<strong className="break-all">{item.email}</strong> ·{" "}
								{label(item.role)} · {ru ? "до " : ""}
								{new Date(item.expires_at).toLocaleDateString(ru ? "ru" : "uz")}
								{ru ? "" : " gacha"}
							</span>
							<Button
								variant="secondary"
								size="sm"
								disabled={revoke.isPending}
								onClick={() => revoke.mutate(item.id)}
							>
								{ru ? "Отозвать приглашение" : "Taklifni qaytarib olish"}
							</Button>
						</li>
					))}
				</ul>
			)}
		</section>
	);
}

export function AcceptInvitation({ ru }: { ru: boolean }) {
	const client = useQueryClient();
	const navigate = useNavigate();
	// The router knows the hash before the browser URL changes.
	const { hash } = useLocation();
	const [token] = useState(hash);
	const accept = useMutation({
		mutationFn: () =>
			request("invitations/accept", {
				method: "POST",
				headers: json,
				body: JSON.stringify({ token }),
			}),
		onSuccess: async () => {
			await client.invalidateQueries({ queryKey: ["my-stores"] });
			await navigate({ to: "/", replace: true });
		},
	});
	return (
		<section className={panel + " grid max-w-lg gap-4"}>
			<p className="m-0 text-muted">
				{ru
					? "Вас пригласили в магазин. Примите приглашение, чтобы начать работу."
					: "Sizni do‘konga taklif qilishdi. Ishni boshlash uchun taklifni qabul qiling."}
			</p>
			<Button
				disabled={!token || accept.isPending}
				aria-busy={accept.isPending}
				onClick={() => accept.mutate()}
			>
				{ru ? "Принять приглашение" : "Taklifni qabul qilish"}
			</Button>
			{(!token || accept.error) && (
				<>
					<p role="alert" className="m-0 type-small text-danger">
						{reason(
							accept.error ?? new ApiError(404, "INVITATION_NOT_FOUND"),
							ru,
						)}
					</p>
					<Account ru={ru} trigger={<Button variant="secondary" />}>
						{ru ? "Войти с другим адресом" : "Boshqa email bilan kirish"}
					</Account>
				</>
			)}
		</section>
	);
}
