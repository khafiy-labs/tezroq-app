import { useEffect, useState } from "react";
import { mount } from "@tezroq/ui/shell";

const params = new URLSearchParams(location.search);
const code =
	params.get("tgWebAppStartParam") ??
	params.get("startapp") ??
	new URLSearchParams(
		new URLSearchParams(location.hash.slice(1)).get("tgWebAppData") ?? "",
	).get("start_param");
const target = code?.match(
	/^([a-z0-9][a-z0-9-]{1,61}[a-z0-9])(?:_([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}))?$/,
);
const slug = target?.[1];
const id = target?.[2];

type Product = {
	id: string;
	name: string;
	variants?: { id: string; combination: string[] }[] | null;
};

function Catalog({ ru }: { ru: boolean }) {
	const [items, setItems] = useState<Product[] | null>();
	useEffect(() => {
		if (!slug || slug.includes("--")) return;
		const controller = new AbortController();
		fetch(`/api/v1/shop/${slug}/products${id ? "/" + id : ""}`, {
			credentials: "omit",
			redirect: "error",
			signal: controller.signal,
		})
			.then(async (response) => {
				if (!response.ok) throw new Error();
				const data = await response.json();
				setItems(id ? [data] : data.items);
			})
			.catch(() => {
				if (!controller.signal.aborted) setItems(null);
			});
		return () => controller.abort();
	}, []);
	if (code === null)
		return (
			<p className="mt-4 text-muted">
				{ru ? "Откройте ссылку магазина" : "Do‘kon havolasini oching"}
			</p>
		);
	if (!slug || slug.includes("--") || items === null)
		return (
			<p
				role="alert"
				className="mt-4 rounded-sm bg-danger-soft px-4 py-3 type-small text-danger"
			>
				{ru ? "Ссылка недоступна" : "Havola mavjud emas"}
			</p>
		);
	if (!items)
		return (
			<output className="mt-4 block text-muted">
				{ru ? "Загрузка…" : "Yuklanmoqda…"}
			</output>
		);
	return (
		<section className="mt-4 flex flex-col gap-3">
			<h2 className="m-0 type-title text-ink">{slug}</h2>
			{!items.length && (
				<p className="m-0 text-muted">{ru ? "Нет товаров" : "Mahsulot yo‘q"}</p>
			)}
			{items.map((product) =>
				id ? (
					<article
						key={product.id}
						className="rounded-md border border-divider p-4"
					>
						<h3 className="m-0 type-heading text-ink">{product.name}</h3>
						<ul className="mt-2 mb-0 flex list-none flex-wrap gap-2 p-0">
							{product.variants?.map((v) => (
								<li
									key={v.id}
									className="rounded-full bg-neutral-soft px-3 py-1 type-small text-ink"
								>
									{v.combination.join(" · ")}
								</li>
							))}
						</ul>
					</article>
				) : (
					<p key={product.id} className="m-0">
						<a
							className="flex min-h-(--size-tap) items-center rounded-md border border-divider px-4 type-body-strong text-ink no-underline hover:bg-panel-sunken"
							href={`/?startapp=${slug}_${product.id}`}
						>
							{product.name}
						</a>
					</p>
				),
			)}
		</section>
	);
}

mount(
	"storefront",
	{ "/": "catalog", "/cart": "cart" },
	(ru) => <Catalog ru={ru} />,
	{ backTo: slug && id ? `/?startapp=${slug}` : undefined },
);
