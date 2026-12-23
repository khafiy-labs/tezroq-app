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
