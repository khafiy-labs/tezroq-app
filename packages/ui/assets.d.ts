declare module "*.svg" {
	const url: string;
	export default url;
}
declare module "*?url" {
	const url: string;
	export default url;
}
declare module "*.css";
interface ImportMeta {
	readonly env: {
		readonly BASE_URL: string;
		readonly VITE_ADMIN_PATH?: string;
		readonly VITE_MAP_TILES_URL?: string;
	};
}
// The types of react-easy-crop use the global namespace that React 19 removed.
declare namespace JSX {
	type Element = import("react").JSX.Element;
}

declare module "*.svg?no-inline" {
	const url: string;
	export default url;
}
