# Публикация Книжного Поиска

## Сайт
GitHub Actions автоматически публикует `index.html` в GitHub Pages при push в `main`.

## API Worker
Worker публикуется отдельно через workflow **Deploy Книжный Поиск API**.

В репозитории GitHub откройте **Settings → Secrets and variables → Actions** и добавьте два Repository secrets:

- `CLOUDFLARE_API_TOKEN` — API Token Cloudflare с разрешением Edit Cloudflare Workers и доступом к нужному аккаунту.
- `CLOUDFLARE_ACCOUNT_ID` — Account ID из Cloudflare Dashboard.

Сами значения не следует отправлять в чат или коммитить в репозиторий.

После добавления секретов запустите workflow **Deploy Книжный Поиск API** через **Actions → Deploy Книжный Поиск API → Run workflow**. Успешный запуск должен завершиться сообщением о публикации Worker.

Публичный адрес API: https://knizhny-poisk-api.diriabas.workers.dev/

Проверка версии: откройте корневой адрес API. В JSON должны быть `"version":"4.9.0"` и `"status":"ok"`.
