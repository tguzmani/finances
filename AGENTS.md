# Finance app instructions

Read [CLAUDE.md](CLAUDE.md) for the project's development conventions.

## Commits

Commit the changes for each requested project task after verifying them. Stage only changes that belong to that task and leave concurrent work unstaged.

## Exchange rates

Use the bot's latest parallel VES/USD rate for ordinary transaction and journal conversions, including freeform entry, Pago Móvil, and `/market`. Read the stored `INTERNAL` rate through `ExchangeRateService.findLatest()`, as existing journal flows do. Use the official BCV rate only when explicitly requested. Google Sheets stores journal amounts in USD.

## Hosting

The production Finance bot runs on Render. Release production changes through the existing Render service.

## Database

The development and production Finance bots always use the same production database. Run the dev bot with the project's configured production database connection. Never start this bot against an isolated or temporary database.
