import { mount } from "@tezroq/ui/shell";
mount("admin", {
	"/": "home",
	"/orders": "orders",
	"/products": "products",
	"/products/new": "product-new",
});
