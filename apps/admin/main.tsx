import { mount } from "@tezroq/ui/shell";
import { isBuyerLink } from "@tezroq/ui/telegram";

// Existing Telegram links pointed at the domain root. After the seller moves
// to the root, keep those links working, including Telegram's fragment data.
const legacyBuyer =
	import.meta.env.BASE_URL === "/" &&
	location.pathname === "/" &&
	isBuyerLink(location);
if (legacyBuyer) location.replace(`/app/${location.search}${location.hash}`);
else
	mount("admin", {
		"/": "home",
		"/orders": "orders",
		"/products": "products",
		"/products/new": "product-new",
	});
