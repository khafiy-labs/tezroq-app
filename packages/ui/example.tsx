import { useState } from "react";
import {
	ActivityTimeline,
	ConfirmDialog,
	DataTable,
	DynamicForm,
	FeatureGate,
	FilterBar,
	MediaUploader,
	PermissionGate,
	StatusBadge,
	VariantBuilder,
} from "./components";

type Draft = {
	name: string;
	price: string;
	quantity: string;
	variants: string[];
	image?: string;
};
type Entry = Draft & { id: string; time: string };

export function ProductExample({ ru }: { ru: boolean }) {
	const [edit, setEdit] = useState(true);
	const [enabled, setEnabled] = useState(true);
	const [variants, setVariants] = useState<string[]>([]);
	const [image, setImage] = useState<string>();
	const [draft, setDraft] = useState<Draft>();
	const [rows, setRows] = useState<Entry[]>([]);
	const [query, setQuery] = useState("");
	const name = ru ? "Название" : "Nomi";
	const price = ru ? "Цена (UZS)" : "Narx (UZS)";
	const quantity = ru ? "Количество" : "Miqdor";
	const options = ru ? "Варианты" : "Variantlar";
	return (
		<section className="example">
			<p>
				{ru
					? "Пример · данные хранятся до выхода со страницы"
					: "Misol · ma’lumot sahifa yopilguncha saqlanadi"}
			</p>
			<label>
				<input
					type="checkbox"
					checked={edit}
					onChange={() => {
						setEdit(!edit);
						setImage(undefined);
						setVariants([]);
					}}
				/>
				{ru ? "Право изменения" : "Tahrirlash huquqi"}
			</label>
			<label>
				<input
					type="checkbox"
					checked={enabled}
					onChange={() => {
						setEnabled(!enabled);
						setVariants([]);
					}}
				/>
				{options}
			</label>
			<PermissionGate
				allowed={edit}
				fallback={<p>{ru ? "Только чтение" : "Faqat ko‘rish"}</p>}
			>
				<DynamicForm
					fields={[
						{ label: name, name: "name", kind: "text", required: true },
						{ label: price, name: "price", kind: "money", required: true },
						{
							label: quantity,
							name: "quantity",
							kind: "quantity",
							required: true,
						},
					]}
					onSubmit={(data) => {
						const read = (key: string) => String(data.get(key)).trim();
						setDraft({
							name: read("name"),
							price: read("price").replace(",", "."),
							quantity: read("quantity").replace(",", "."),
							image,
							variants: enabled ? variants : [],
						});
					}}
				>
					<MediaUploader
						label={ru ? "Изображение" : "Rasm"}
						onSelect={(file) => setImage(file?.name)}
					/>
					<FeatureGate allowed={enabled}>
						<VariantBuilder
							label={options + (ru ? " через запятую" : " (vergul bilan)")}
							values={variants}
							onChange={setVariants}
						/>
					</FeatureGate>
					<button type="submit">{ru ? "Добавить" : "Qo‘shish"}</button>
				</DynamicForm>
				{draft && (
					<ConfirmDialog
						title={`${draft.name} · ${draft.price} UZS × ${draft.quantity}`}
						cancel={ru ? "Отмена" : "Bekor qilish"}
						confirm={ru ? "Подтвердить" : "Tasdiqlash"}
						onCancel={() => setDraft(undefined)}
						onConfirm={() => {
							setRows([
								{
									...draft,
									id: crypto.randomUUID(),
									time: new Date().toISOString(),
								},
								...rows,
							]);
							setDraft(undefined);
						}}
					/>
				)}
			</PermissionGate>
			<FilterBar label={ru ? "Поиск" : "Qidirish"} onChange={setQuery} />
			<DataTable
				rows={rows.filter((row) =>
					row.name.toLowerCase().includes(query.trim().toLowerCase()),
				)}
				empty={ru ? "Нет результатов" : "Natija yo‘q"}
				columns={[
					{
						label: name,
						cell: (r) => (
							<>
								{r.name}
								<br />
								{r.variants.join(", ")} {r.image}
							</>
						),
					},
					{ label: price, cell: (r) => r.price },
					{ label: quantity, cell: (r) => r.quantity },
					{
						label: ru ? "Статус" : "Holat",
						cell: () => (
							<StatusBadge>{ru ? "Черновик" : "Qoralama"}</StatusBadge>
						),
					},
				]}
			/>
			<ActivityTimeline
				events={rows.map((r) => ({
					...r,
					text: r.name + (ru ? " добавлено" : " qo‘shildi"),
				}))}
			/>
		</section>
	);
}
