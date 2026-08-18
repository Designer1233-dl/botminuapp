# NeonDrop Raffle Mini App

Telegram Mini App for paid raffles with referral boosts, mock CryptoBot payments, and a neon ball-race finale.

## What is included

- admin creates a raffle
- prize pool is split across winners
- payment intent is generated for CryptoBot
- participants join and receive referral links
- each invited user increases chance weight
- backend picks winners with weighted random
- frontend plays a full neon race scene on canvas

## Project structure

- `backend/server.js` - HTTP API and env-based config
- `frontend/index.html` - Mini App UI
- `frontend/app.js` - frontend logic
- `frontend/race.js` - canvas race renderer
- `frontend/styles.css` - neon styling
- `data/store.json` - local storage file
- `.env.example` - env template for Bothost

## Environment variables

Configure everything through environment variables:

- `APP_NAME` - app name for logs
- `PORT` - server port
- `PUBLIC_BASE_URL` - public HTTPS URL of the Mini App, for example `https://your-app.bothost.ru`
- `BOT_USERNAME` - Telegram bot username
- `TELEGRAM_APP_PATH` - Mini App path in Telegram, usually `app`
- `CRYPTOBOT_USERNAME` - CryptoBot username, default `CryptoBot`
- `DATA_FILE_PATH` - path to JSON storage
- `CORS_ORIGIN` - allowed CORS origin
- `AUTO_CONFIRM_PAYMENTS` - `true` or `false`

Example:

```env
APP_NAME=NeonDrop Raffle
PORT=3000
PUBLIC_BASE_URL=https://your-app.bothost.ru
BOT_USERNAME=your_bot
TELEGRAM_APP_PATH=app
CRYPTOBOT_USERNAME=CryptoBot
DATA_FILE_PATH=./data/store.json
CORS_ORIGIN=*
AUTO_CONFIRM_PAYMENTS=true
```

## Run locally

```powershell
C:\Users\natan\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe backend/server.js
```

Then open:

```text
http://localhost:3000
```

## Bothost deploy

1. Upload this project to GitHub.
2. Create a `Node.js` project in Bothost.
3. Set the start command:

```bash
node backend/server.js
```

4. Add the values from `.env.example` in the Bothost environment settings.
5. Set `PUBLIC_BASE_URL` to your real Bothost HTTPS domain.
6. Connect that URL in `@BotFather` as your Mini App button or menu button.

## Current limitations

- payment flow is mock, not real CryptoBot API yet
- storage is JSON, not PostgreSQL yet
- Telegram `initData` validation is not added yet
- no real bot code for `web_app` button yet
