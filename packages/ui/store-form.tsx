import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "./button";
import { controlClass, FormField, Select } from "./components";
import { useLoading } from "./loader";
import { ApiError, request, type Store } from "./session";
import { errors, Failure } from "./stores";

type Values = { name: string; slug: string; time_zone: string };
type Settings = Values & { store_id: string };
const keys = ["name", "slug", "time_zone"] as const;
// The server has the same rules.
const slugPattern = /^(?!.*--)[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;
const maxName = 120;

/** The active store: name, address and time zone. Mount it with the store ID as the key. */
export function StoreForm({
	store,
	ru,
	onSaved,
}: {
	store: Store;
	ru: boolean;
	onSaved: () => void;
}) {
	const settings = useQuery({
		queryKey: ["store", store.store_id],
		queryFn: async ({ signal }) => {
			const data = await request<Settings>("store", { signal });
			// Another tab can switch the store of the session.
			if (data.store_id !== store.store_id) throw new ApiError(409);
			return data;
		},
	});
	useLoading(settings.isPending);
	if (settings.error)
		return (
			<Failure
				error={settings.error}
				lang={ru ? "ru" : "uz-Latn"}
				retry={() => void settings.refetch()}
			/>
		);
	if (!settings.data) return null;
	return <Fields initial={settings.data} ru={ru} onSaved={onSaved} />;
}

function Fields({
	initial,
	ru,
	onSaved,
}: {
	initial: Settings;
	ru: boolean;
	onSaved: () => void;
}) {
	const client = useQueryClient();
	const [saved, setSaved] = useState(initial);
	const [draft, setDraft] = useState<Values>(initial);
	const values = { ...draft, name: draft.name.trim(), slug: draft.slug.trim() };
	const changes = Object.fromEntries(
		keys
			.filter((key) => values[key] !== saved[key])
			.map((key) => [key, values[key]]),
	);
	const dirty = Object.keys(changes).length > 0;
	const save = useMutation({
		mutationFn: () =>
			request<Settings>("store", {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					...changes,
					expected_store_id: saved.store_id,
				}),
			}),
		onSuccess: (result) => {
			setSaved(result);
			setDraft(result);
			// The header shows the new name at once.
			client.setQueriesData<{ stores: Store[] }>(
				{ queryKey: ["my-stores"] },
				(data) =>
					data && {
						stores: data.stores.map((s) =>
							s.store_id === result.store_id
								? { ...s, name: result.name, slug: result.slug }
								: s,
						),
					},
			);
			onSaved();
		},
	});
	const nameError =
		"name" in changes && !values.name
			? ru
				? "Введите название"
				: "Nomini kiriting"
			: undefined;
	const taken =
		save.error instanceof ApiError && save.error.code === "SLUG_TAKEN";
	const slugError =
		"slug" in changes && !slugPattern.test(values.slug)
			? ru
				? "От 3 до 63 знаков: латинские строчные буквы, цифры и одиночные дефисы между ними"
				: "3–63 belgi: kichik lotin harflari, raqamlar va ular orasida bittadan chiziqcha"
			: taken
				? ru
					? "Этот адрес занят"
					: "Bu havola nomi band"
				: undefined;
	function set(change: Partial<Values>) {
		setDraft({ ...draft, ...change });
		save.reset();
	}
	const zones = Intl.supportedValuesOf("timeZone");
	if (!zones.includes(saved.time_zone)) zones.unshift(saved.time_zone);
	return (
		<form
			noValidate
			className="rounded-md border border-divider bg-panel p-4 shadow-card"
			onSubmit={(e) => {
				e.preventDefault();
				if (dirty && !nameError && !slugError) save.mutate();
			}}
		>
			<fieldset
				disabled={save.isPending}
				className="m-0 grid min-w-0 gap-4 border-0 p-0 md:grid-cols-2"
			>
				<legend className="mb-4 p-0 type-heading text-ink">
					{ru ? "Данные магазина" : "Do‘kon ma’lumotlari"}
				</legend>
				<div className="md:col-span-2">
					<FormField
						label={ru ? "Название магазина" : "Do‘kon nomi"}
						required
						error={nameError}
					>
						{(props) => (
							<input
								{...props}
								className={controlClass}
								name="name"
								maxLength={maxName}
								required
								value={draft.name}
								onChange={(e) => set({ name: e.target.value })}
							/>
						)}
					</FormField>
				</div>
				<FormField
					label={ru ? "Адрес в ссылке" : "Havola nomi"}
					required
					error={slugError}
					hint={
						"slug" in changes
							? ru
								? "После сохранения старые ссылки на магазин перестанут работать"
								: "Saqlangach, do‘konning eski havolalari ishlamay qoladi"
							: undefined
					}
				>
					{(props) => (
						<input
							{...props}
							className={controlClass}
							name="slug"
							maxLength={63}
							autoCapitalize="none"
							autoComplete="off"
							spellCheck={false}
							required
							value={draft.slug}
							onChange={(e) => set({ slug: e.target.value.toLowerCase() })}
						/>
					)}
				</FormField>
				<FormField label={ru ? "Часовой пояс" : "Vaqt zonasi"}>
					{(props) => (
						<span className="mt-1.5 block">
							<Select
								{...props}
								name="time_zone"
								value={draft.time_zone}
								onChange={(e) => set({ time_zone: e.target.value })}
							>
								{zones.map((zone) => (
									<option key={zone}>{zone}</option>
								))}
							</Select>
						</span>
					)}
				</FormField>
				<div className="flex flex-wrap items-center gap-3 md:col-span-2">
					<Button type="submit" disabled={!dirty || !!nameError || !!slugError}>
						{ru ? "Сохранить" : "Saqlash"}
					</Button>
					{save.isSuccess && !dirty && (
						<output className="type-small font-semibold text-success">
							{ru ? "Сохранено" : "Saqlandi"}
						</output>
					)}
					{save.error && !taken && (
						<p role="alert" className="m-0 type-small text-danger">
							{(save.error instanceof ApiError &&
								errors[save.error.status]?.[ru ? 1 : 0]) ||
								(ru ? "Не сохранено" : "Saqlanmadi")}
						</p>
					)}
				</div>
			</fieldset>
		</form>
	);
}
