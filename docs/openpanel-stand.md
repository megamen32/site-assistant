# Стенд OpenPanel 3.35.4 для контрольного сценария · 17.12.2026

Изолированный QA-стенд для [серии 4](handoff.md#серия-4-первый-опыт-с-openpanel) собран из одного коммита тега `v3.35.4` — `71d9ef8c7734163e2e8c365fc0feeac91fcc4c28`. Только синтетические данные, порты опубликованы на `127.0.0.1`, ключи остаются на сервере.

## Сборки

| Образ | Идентификатор | Размер | Источник |
| --- | --- | --- | --- |
| `openpanel-api:3.35.4-local` | `71e8cbba21b0` | 1.38 ГБ | `apps/api/Dockerfile.qa` (отклонение ниже) |
| `openpanel-dashboard:3.35.4-local` | `9b8334200fa8` | 283 МБ | `apps/start/Dockerfile` без изменений |

Отклонения от исходников `v3.35.4`:

- В `apps/api/Dockerfile.qa` добавлены только `ARG PRISMA_ENGINES_MIRROR` и `ENV PRISMA_ENGINES_MIRROR=$PRISMA_ENGINES_MIRROR` в каждой стадии сборки. Исходники приложения и панели не менялись.
- Причина: с server-100 прямое TLS-соединение к `binaries.prisma.sh` сбрасывается. На время сборки локальное зеркало на `127.0.0.1:37899` отдавало четыре движка Prisma для `debian-openssl-3.0.x` (`schema-engine`, `query-engine`, `libquery_engine.so.node`, `prisma-fmt`) с файлами `.gz`, `.gz.sha256`, `.sha256`. Сборка API: `docker build --network=host --build-arg PRISMA_ENGINES_MIRROR=http://127.0.0.1:37899 -f apps/api/Dockerfile.qa -t openpanel-api:3.35.4-local .`. После сборки зеркало остановлено.
- Стенд описан своим `docker-compose.qa.yml`: именованные тома вместо каталогов на хосте, healthcheck у каждого сервиса, `ROLE=worker` у второго контейнера API, Caddy на `127.0.0.1:37890` (панель и `/api`), API напрямую на `127.0.0.1:37891`, порты БД, Redis, ClickHouse и Redpanda наружу не опубликованы. В `.env` добавлены `API_URL_SSR=http://op-api:3000`, `DISABLE_PING=true`, `DISABLE_FAVICON_FETCH=true`, `AUTOMATIC_MIGRATIONS=true`; остальные секреты синтетические и локальные.

## Запуск и остановка

Рабочий каталог стенда на время QA: `/srv/agent-scratch/.tmp/expiring/openpanel-qa-125/` (0700; `docker-compose.qa.yml`, `Caddyfile`, `.env` 0600, `qa-keys.json` 0600, `acceptance.py`). Ключи не печатать и не переносить в отчёт.

Запуск: `docker compose -f docker-compose.qa.yml up -d`. Нагруженный сервер может не успеть пройти первый healthcheck API за `start_period`; после того как `op-api` стал `healthy`, повторный `up -d` поднимает остальные сервисы. Панель через Caddy отвечает после прогрева около минуты. До приёмки дождаться миграций ClickHouse (`AUTOMATIC_MIGRATIONS=true`) и двух солей в PostgreSQL (их создаёт `op-worker` после полного старта). Без `AUTOMATIC_MIGRATIONS=true` таблицы ClickHouse не создаются: `/track` отвечает 500.

Остановка:

- остановить и сохранить данные: `docker compose -f docker-compose.qa.yml down`;
- остановить и удалить данные стенда: `docker compose -f docker-compose.qa.yml down -v` (удаляет тома PostgreSQL, Redis, ClickHouse и Redpanda; локальные образы и `qa-keys.json` остаются);
- зеркало движков Prisma уже остановлено; при пересборке его поднимают заново на `127.0.0.1:37899`.

## Результаты приёмки · 17.12.2026, прогон `d3bdcc`

Чистый прогон после сброса PostgreSQL, ClickHouse и Redis на образах выше, `14/14` проверок `acceptance.py`:

- **Проекты и ключи.** Созданы два проекта (`qa-a-d3bdcc`, `qa-b-d3bdcc`), отдельные `write`- и `read`-ключи, плюс `root` для управления. Ключи передаются заголовками `openpanel-client-id` и `openpanel-client-secret`.
- **Запись.** Четыре `POST /track` на один адрес API (`http://127.0.0.1:37891`): проект A — `visit_open` и `visit_finish` для визита 1 и `visit_open` для визита 2; проект B — один `visit_open`. Все ответы 200. В экспорте A три исходные записи (`visit_open` ×2, `visit_finish` ×1), два различимых визита (`qa-d3bdcc-p1` и `qa-d3bdcc-p2`) с разными сессиями, свойства `qa_run` и `__deviceId` сохранены; в B одна запись (`qa-d3bdcc-p3`). Фактическое преобразование OpenPanel: кроме трёх исходных событий `/export/events` возвращает две производные строки `session_start` (по одной на визит), всего 5 строк в A и 2 в B; свойства видны с `includes=properties`.
- **Чтение.** `/export/charts` (`range=7d`, `interval=day`, `series` JSON-массивом) — суммы `visit_open = 2`, `visit_finish = 1` по дню `2026-12-17`. `/insights/qa-a-d3bdcc/funnel?steps=visit_open&steps=visit_finish&groupBy=session_id` — `users: 2 → 1`, `totalUsers: 2`, `completedUsers: 1`, `overallConversionRate: 50`, воронка 1/2. `/insights/qa-a-d3bdcc/overview` — `unique_visitors: 2`, `total_sessions: 2`; у B — `1` и `1`.
- **Изоляция.** `read`-ключ A на экспорте B — 403; `read`-ключ B на экспорте A — 403; `write`-ключ на экспорте — 401; `read`-ключ на управлении — 401; чужой секрет с чужим Origin на `/track` — 401; в экспорте A нет профиля из B. Особенность 3.35.4: `/insights/:projectId/*` с `read`-ключом игнорирует чужой `projectId` в пути и всегда возвращает данные своего проекта (B отвечает 200 с данными B, не A), тогда как `/export/*` с чужим `projectId` отвечает 403. Ещё одна особенность: `/track` с неверным секретом принимается, если `Origin` входит в CORS проекта (штатное поведение браузерного SDK); серверный адаптер должен передавать верный секрет или проект должен не разрешать чужой Origin.
- **Скриншот в Chrome.** Синтетический владелец вошёл в панель на `http://127.0.0.1:37890`; страница проекта A показывает 2 уникальных посетителя и 2 сессии, страница организации — 2 и 1 по проектам. Снимки: `/tmp/opencode/intent-landing-qa/op-project-a.png` и `op-overview.png`.

## Повторный прогон

Для чистого доказательства «2 открытия → 1 завершение» нужен свежий проект: воронка считает все события проекта, а `--reuse` добавляет новый прогон в те же проекты. Сброс: `drop schema public cascade; create schema public;` в PostgreSQL, пересоздать базу `openpanel` в ClickHouse, `FLUSHALL` в Redis, перезапустить `op-api` и `op-worker` (миграции и соли создаются заново), удалить `qa-keys.json`. Затем `python3 acceptance.py` создаёт владельца, проекты, ключи, пишет события и проверяет чтение, воронку, график, обзор и изоляцию; `python3 acceptance.py --reuse` сохраняет ключи и добавляет ещё один прогон в те же проекты.
