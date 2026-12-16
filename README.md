# Site Assistant

[Демонстрация](https://site-assistant.bezrabotnyi.com/) · [Кабинет](https://site-assistant.bezrabotnyi.com/admin) · [Спецификация, исследование и приёмка](docs/site-assistant.md)

Помощник объясняет действия, показывает элементы или заполняет форму в текущей вкладке. Для установки создайте проект в кабинете, задайте точный origin (без пути), модель и лимиты. Включите проект, сохраните и вставьте полученный тег в шаблон сайта:

```html
<script async src="https://site-assistant.bezrabotnyi.com/v1.js" data-project="PROJECT"></script>
```

`data-sa-id` на `body` и элементах задаёт неперсональные имена в отчётах. `data-sa-private` исключает участок интерфейса из наблюдения. Атрибут `data-analytics="off"` на теге отключает сбор. Для отзыва разрешения отправьте `CustomEvent('site-assistant:consent', {detail:false})` элементу `site-assistant-widget`. Встроенные отчёты читают SQLite. Подключение Rybbit пока описано в спецификации.

## Локальный запуск

Нужны Rust с edition 2024, Node.js 24 с npm и совместимый с OpenAI сервер. По умолчанию используется Ollama на `127.0.0.1:11434`, профили `qwen3.5:4b` и `qwen3.5:2b`.

```sh
npm ci
cargo build --locked
cargo run --locked
```

Откройте `http://127.0.0.1:37878/`. Для входа в `/admin` передайте сервису `ADMIN_TOKEN` длиной от 32 символов через защищённое окружение. Без ключа кабинет закрыт. `SITE_ORIGIN` определяет origin демопроекта при создании базы, `DB_PATH` — файл SQLite. `PROVIDERS` — JSON-массив профилей с `model`, `url`, `key_env` (имя переменной с ключом), `input` и `output` (миллионные доли доллара за тысячу токенов). Для каждого профиля используйте уникальное имя модели.

## Проверки и выпуск

```sh
cargo fmt --all --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
npm run check
npm test
```

`npm run check` требует собранный debug-бинарник и Google Chrome (`CHROME_BIN`). Проверяет установку с чистой базой и тестовым провайдером. `npm test` работает с настоящей моделью на запущенном сайте (`SITE`). На доверенном `main` для очереди GitHub Actions используется одноразовый runner: `bash tools/ci-once.sh` на сервере сборки. Он снимается после одного задания.

Виджет пишем на строгом TypeScript. `build.rs` вызывает проверку типов до упаковки. В Rust встраивается готовый JavaScript, в браузере ничего компилировать не нужно. Чистые решения находятся в `web/actions.ts` и `src/policy.rs`, DOM и сеть — в адаптерах. Цель для исходников — до 400 строк после форматирования, предел — 600. Не редактируйте артефакты MIT в `vendor/` вручную; для воспроизведения из закреплённых ревизий используйте `tools/sync-engine.sh`.

Для установки на Linux соберите `cargo build --release --locked` и выполните `SITE_ORIGIN=https://ваш-домен bash deploy/install.sh` с действительным ASCII-доменом. Настройки пользовательской службы хранятся в `~/.config/site-assistant/service.env`, база и бинарник — в `~/.local/share/site-assistant/`. Повторная установка сохраняет настройки и данные. HTTPS настраивается отдельно; пример для действующего входного прокси в `deploy/nginx/`.
