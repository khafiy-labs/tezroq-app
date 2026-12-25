const token = location.hash.slice(1);
history.replaceState(null, "", "/login");
const button = document.querySelector("button");
const link = document.querySelector("a");
const status = document.querySelector("p");
function finish(text) {
	status.textContent = text;
	button.hidden = true;
	link.hidden = false;
}
const invalid =
	"Havola noto‘g‘ri yoki eskirgan. Kirish sahifasida yangisini oling. · Ссылка неверная или устарела. Запросите новую на странице входа.";
if (!token) finish(invalid);
button.onclick = async () => {
	button.disabled = true;
	const response = await fetch("/api/v1/auth/email/verify", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ token }),
	}).catch(() => undefined);
	button.disabled = false;
	if (response?.ok)
		finish(
			"Siz kirdingiz. Avvalgi oynaga qayting yoki boshqaruv panelini oching. · Вы вошли. Вернитесь в прежнее окно или откройте панель управления.",
		);
	else if (response?.status === 401) finish(invalid);
	else
		status.textContent =
			"Kirib bo‘lmadi. Birozdan so‘ng qayta urining. · Не удалось войти. Повторите попытку позже.";
};
