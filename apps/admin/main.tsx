import { mount } from "@tezroq/ui/shell";

// Existing Telegram links pointed at the domain root. After the seller moves
// to the root, keep those links working, including Telegram's fragment data.
const params = new URLSearchParams(location.search);
const fragment = new URLSearchParams(location.hash.slice(1));
const legacyBuyer =
	import.meta.env.BASE_URL === "/" &&
	location.pathname === "/" &&
	(params.has("bot") ||
		params.has("startapp") ||
		params.has("tgWebAppStartParam") ||
		fragment.has("tgWebAppData") ||
		fragment.has("tgWebAppStartParam"));
if (legacyBuyer) location.replace(`/app/${location.search}${location.hash}`);
else
	mount("admin", {
		"/": "home",
		"/orders": "orders",
		"/products": "products",
		"/products/new": "product-new",
	});
