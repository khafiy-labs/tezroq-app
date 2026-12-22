# Tezroq Core

[Texnik topshiriq](docs/core.md) · [Linear](https://linear.app/khafiylabs/project/tezroquz-50bb9b79593e) · [OpenAI Symphony](https://github.com/openai/symphony)

## VPS

Bu repozitoriy navbat boshqaruvini saqlaydi. Ilova B01.01 dan boshlanadi.
Symphony tajriba bosqichida. Uni ishlab chiqarish tizimlaridan ajratilgan Linux VPS da alohida oddiy foydalanuvchi bilan ishlating. Faqat shu repozitoriyga yozish va PR huquqi, CI uchun tegishli workflow huquqi hamda Linear jamoasiga cheklangan kalit kerak. Serverdagi kod va agent tarmoqdan foydalanadi. Serverga mijoz ma’lumoti yoki production kalitlarini joylamang.

Mac’da Git, Python 3.9+, SSH va repozitoriyga kirish kerak. Avval server host kaliti known_hosts da ishonchli saqlanganini tekshiring. Yopiq repozitoriyning yangi nusxasida quyidagini bajaring.

```bash
bash ops/mac-deploy.sh
```

Skript bitta SSH ulanishini ochadi. Mac OpenAI Symphony nightly, Codex CLI va gh Linux fayllarini rasmiy GitHub Releases orqali olib, SHA-256 qiymatlarini tekshiradi. VPS da deploy foydalanuvchisining ~/tezroq-install katalogiga yuboradi. Xizmatlar alohida tezroq-bot foydalanuvchisi bilan ishlaydi. U sudo guruhiga qo‘shilmaydi. Compose va haqiqiy PostgreSQL sinovlari uchun docker guruhiga qo‘shiladi. Bu xostda root huquqiga teng, chunki shu serverda boshqa loyiha konteynerlari ham ishlaydi. Agent faqat o‘z Compose loyihasini boshqarishi kerak.

Terminalda faqat shu repo uchun Contents, Pull requests va Workflows yozish, Actions va Checks o‘qish vakolatli GitHub tokenini, Codex qurilma tasdig‘ini va Linear kalitini kiriting. Kalitlar xizmat foydalanuvchisining ~/.config/tezroq katalogida 0600 bilan saqlanadi. Git transporti talab qilinmaydi. api.github.com, api.linear.app va Codex tarmoq ulanishi zarur. API yopiq bo‘lsa jarayon to‘xtaydi. ops/vps-toolchain.sh har deployda bubblewrap, uning AppArmor profili (Ubuntu 24.04 user namespace cheklovi uchun), make, mahkamlangan Go, Node va pnpm versiyalarini SHA-256 tekshiruvi bilan /usr/local ga o‘rnatadi.

Serverda xizmatlar holatini ko‘rish uchun deploy foydalanuvchisidan quyidagini bajaring.

```bash
sudo -Hu tezroq-bot env XDG_RUNTIME_DIR=/run/user/$(id -u tezroq-bot) systemctl --user status tezroq-symphony tezroq-queue
```

## Navbat

Bitta VPS va bitta dispatcher ishlating. Parallel ravishda boshqa avtomatizatsiya yoki qo‘lda Todo vazifalarini boshlamang. ops/queue.json 18 bosqich va 68 ishni B raqami bilan tartiblaydi. Dastlab KHA-21 olinadi. Dispatcher har daqiqada holatni o‘qiydi. Faol vazifa Backlog ga qaytsa navbat to‘xtaydi. Muammo bartaraf etilgach o‘sha vazifani Todo ga o‘tkazing. Oldingi vazifa Done bo‘lishi va codex/KHA-XX tarmog‘idan main ga PR qo‘shilgani tasdiqlanishi kerak. Bosqichning barcha bolalari tugagach bosh vazifa yopiladi.

Test, uch urinish, tekshiruvlar va merge siyosati WORKFLOW.md orqali agentga beriladi. Majburiy GitHub tekshiruvlarini repository rulesets orqali qo‘shimcha mustahkamlash mumkin. To‘xtatish uchun `systemctl --user disable --now tezroq-queue tezroq-symphony` ishlating. Navbat testi uchun `python3 -m unittest discover -s ops` buyrug‘ini bajaring.

## Claude Pro rejimi

Mac’da rasmiy Claude Code orqali `claude setup-token` bajaring. Keyin repozitoriy ichida `bash ops/mac-deploy.sh claude` buyrug‘ini ishlating. Tokenni VPS so‘raganda yashirin maydonga kiriting. Xizmat avvalgi GitHub va Linear kalitlarini qayta ishlatadi. Claude rejimida Codex avtorizatsiyasi talab qilinmaydi. VPS’da claude.ai, Anthropic yuklash serverlari va api.anthropic.com ochiq bo‘lishi kerak.

Navbat tezroq-queue va tezroq-claude orqali yuradi. Faqat bir agentni ishlating. Claude Pro OAuth ishlatiladi. Qo‘shimcha pullik sarfni istamasangiz Anthropic hisobida extra usage ni o‘chiring. GitHub Actions daqiqalari alohida hisoblanadi. Claude tahrirlash vositalaridan foydalanadi. Buyruq bajarish va CI testlari GitHub Actions orqali amalga oshiriladi. GitHub Actions o‘chirilgan yoki majburiy tekshiruv muvaffaqiyatsiz bo‘lsa kod qo‘shilmaydi.

Login yoki limit xatosida navbat Backlog da kutadi. Sabab bartaraf etilganda vazifani Todo ga qaytaring. Uchta muvaffaqiyatsiz CI urinishidan so‘ng PRni qo‘lda ko‘rib chiqing. Tashqi qurilma va real staging dalillari zarur bo‘lsa ularni alohida tekshiring. Xizmatni tekshirish yoki to‘xtatish uchun VPS’da quyidagi buyruqlardan foydalaning.

```bash
sudo -Hu tezroq-bot env XDG_RUNTIME_DIR=/run/user/$(id -u tezroq-bot) systemctl --user status tezroq-claude tezroq-queue
sudo -Hu tezroq-bot env XDG_RUNTIME_DIR=/run/user/$(id -u tezroq-bot) systemctl --user disable --now tezroq-queue tezroq-claude
```

Codex ruxsati olingach vazifa tugagan paytda Mac’da `bash ops/mac-deploy.sh codex` orqali rejimni almashtiring.

## Local development

Use GNU Make, Go 1.27.5 with a C compiler for race tests, Node.js 26.15.1
and pnpm 12.30.1. From the repository root run `make bootstrap && make verify`.
Bootstrap checks .env.example directly and leaves any local .env untouched.

Run `make format` to apply formatting. Verification runs `make lint`,
`make format-check`, `make typecheck` and `make test`. Add frontend
workspaces under apps/ or packages/ and extend the root tsconfig.json.

## PostgreSQL roles and pools

Fresh local Compose clusters install the roles in compose.yaml. For an existing
local cluster without these roles, apply the roles SQL once as the administrator
in the postgres database. Transfer any existing tezroq schema, readiness view
and Goose metadata ownership to tezroq_migrate before upgrading. Run Goose
with that login only. Local trust authentication is for isolated development.
For integration tests use a disposable Compose cluster and set TEST_DATABASE_URL
to its admin URL so the tests can create temporary databases owned by the migrator.

Set API_REPLICAS and WORKER_REPLICAS to peak concurrent counts including rollout
overlap (default one each). Compose passes the corresponding count as DB_REPLICAS
alongside the service-specific DATABASE_URL. Each process gets the role limit
divided by its replica count, rounded down. Three API replicas get 16 each
and two workers get 12 each. With two migration slots that leaves 26 of 100
for operations and reserved slots. Counts above the role limit fail startup.
Keep HTTP calls outside WithinTx and send side effects only after commit.

## Cyrus

Linear’da Cyrus’ga biriktirilgan task alohida branch’da bajariladi va PR ochiladi. PR’ni loyiha egasi tekshirib, merge qiladi.
