declare module "*.svg" {
	const url: string;
	export default url;
}
interface ImportMeta {
	readonly env: {
		readonly BASE_URL: string;
		readonly VITE_ADMIN_PATH?: string;
	};
}
// The types of react-easy-crop use the global namespace that React 19 removed.
declare namespace JSX {
	type Element = import("react").JSX.Element;
}
