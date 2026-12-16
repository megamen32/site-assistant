# Установка Site Assistant

[Демонстрация](https://site-assistant.bezrabotnyi.com/) · [Кабинет](https://site-assistant.bezrabotnyi.com/admin) · [Спецификация, исследование и приёмка](site-assistant.md)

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

`npm run check` требует собранный debug-бинарник и Google Chrome (`CHROME_BIN`). Проверяет установку с чистой базой и тестовым провайдером. `npm test` работает с настоящей моделью на запущенном сайте (`SITE`). Для основной ветки и pull request GitHub Actions запускает проверки на стандартном Ubuntu без ключей моделей.

Виджет пишем на строгом TypeScript. `build.rs` вызывает проверку типов до упаковки. В Rust встраивается готовый JavaScript, в браузере ничего компилировать не нужно. Чистые решения находятся в `web/actions.ts` и `src/policy.rs`, DOM и сеть — в адаптерах. Цель для исходников — до 400 строк после форматирования, предел — 600.

Сборка уже содержит готовый пакет [BezBrowser Embedded](https://github.com/megamen32/bezbrowser), контракт типов и лицензию MIT в `vendor/`. Для воспроизведения из закреплённой ревизии запустите `BEZBROWSER=/путь/к/bezbrowser bash tools/sync-engine.sh`. Скрипт проверяет контрольные суммы. Вручную изменять копии не нужно.

Для установки на Linux соберите `cargo build --release --locked` и выполните `SITE_ORIGIN=https://ваш-домен bash deploy/install.sh` с действительным ASCII-доменом. Настройки пользовательской службы хранятся в `~/.config/site-assistant/service.env`, база и бинарник — в `~/.local/share/site-assistant/`. Повторная установка сохраняет настройки и данные. HTTPS настраивается отдельно; пример для действующего входного прокси в `deploy/nginx/`.

## Проверка агентского цикла

После `npm ci` нужны Rust от 1.91, Chrome (`CHROME_BIN`) и Ollama с `qwen3.5:4b` на `127.0.0.1:11434`. Запустите `cargo test --locked browser_round_trip -- --ignored --nocapture`. Обычный CI компилирует эту проверку, но пропускает запуск локальной модели.

Chrome открывает изолированную форму с собранным виджетом. Вместо рабочего `/plan` Playwright передаёт наблюдение тесту Rust через стандартные потоки. SDK запрашивает изменение флага, получает независимо прочитанное состояние и завершает задачу. Тест сверяет расходы обоих шагов с ответами Ollama и локальным отчётом в памяти. Сервис, внешние ключи и данные посетителей не нужны.
