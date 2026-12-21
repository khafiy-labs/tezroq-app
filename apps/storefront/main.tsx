import { useEffect, useState } from "react";
import { mount } from "../../packages/ui/shell";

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
			<p>{ru ? "Откройте ссылку магазина" : "Do‘kon havolasini oching"}</p>
		);
	if (!slug || slug.includes("--") || items === null)
		return (
			<p role="alert">{ru ? "Ссылка недоступна" : "Havola mavjud emas"}</p>
		);
	if (!items) return <p role="status">{ru ? "Загрузка…" : "Yuklanmoqda…"}</p>;
	return (
		<section>
			<h2>{slug}</h2>
			{!items.length && <p>{ru ? "Нет товаров" : "Mahsulot yo‘q"}</p>}
			{items.map((product) =>
				id ? (
					<article key={product.id}>
						<h3>{product.name}</h3>
						<ul>
							{product.variants?.map((v) => (
								<li key={v.id}>{v.combination.join(" · ")}</li>
							))}
						</ul>
					</article>
				) : (
					<p key={product.id}>
						<a href={`/?startapp=${slug}_${product.id}`}>{product.name}</a>
					</p>
				),
			)}
		</section>
	);
}

mount("storefront", { "/": "catalog", "/cart": "cart" }, (ru) => (
	<Catalog ru={ru} />
));
