/** The format that the server stores, for comparing two phones. */
function normal(phone: string) {
	const text = phone.replace(/[\s()-]/g, "").replace(/^00/, "+");
	if (/^\d{9}$/.test(text)) return "+998" + text;
	return /^998\d{9}$/.test(text) ? "+" + text : text;
}
export const samePhone = (a: string, b: string) => normal(a) === normal(b);

type Person = { name: string; phone: string };
/** Two people can share a name, so only the phone tells them apart. */
export const samePerson = (a: Person, b: Person) =>
	a.name.trim() === b.name.trim() && samePhone(a.phone, b.phone);
