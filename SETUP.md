# MTP Miner: setup guide

## Deploy on Render
| Setting | Value |
|---|---|
| Build command | `npm install && npm run build` |
| Start command | `node .output/server/index.mjs` |
| Health check path | `/api/health` |

`render.yaml` already contains all of this (use **New → Blueprint**).

### Environment variables
| Key | What it is |
|---|---|
| `BOT_TOKEN` | Main bot token from BotFather |
| `BOT_USERNAME` | Main bot username, without @ |
| `WEBAPP_URL` | Your Render URL, e.g. `https://mtp-miner.onrender.com` |
| `ADMIN_CHAT_ID` | Your Telegram ID (you become the owner) |
| `MONGODB_URI` / `MONGODB_DB` | MongoDB Atlas connection string / database name |
| `MTP_SESSION_SECRET` | Long random string (Render can generate it) |
| `WEBHOOK_SECRET` | Random string, also used as `secret_token` in setWebhook |
| `CHANNEL_ID` | Channel used by "join channel" tasks (optional) |
| `NODE_OPTIONS` | `--max-old-space-size=384` (keeps the free 512 MB plan stable) |

### Webhooks (open once in a browser, replace the values)
```
https://api.telegram.org/bot<BOT_TOKEN>/setWebhook?url=<WEBAPP_URL>/api/bot&secret_token=<WEBHOOK_SECRET>
```

## Account verification (0.5 TON)
* Withdrawals need a verified account. A user verifies once by paying **0.5 TON** from the connected wallet (Wallet tab → Account verification).
* The payment goes to the deposit wallet (**/setdepositaddress**, must be set) with a unique memo; the server finds it on TonAPI and verifies the account automatically. No admin review.
* The fee is changed in `VERIFY_FEE_TON` in `src/lib/mtp/config.ts`.
* Deposits and NFT holds do NOT verify an account. Everyone, including past depositors and NFT Holders, must pay the 0.5 TON once.
* If TonAPI is down, the owner can finish a payment with **/confirmdeposit <id>**, or verify a user directly with **/verifyuser <telegramId>** (**/unverifyuser <telegramId>** removes it).
* The old face-scan verification was removed. Accounts that were face-verified before are NOT verified now and must pay.

## Commands
**Admin:** /stats /totalusers /withdrawals /approvewithdraw /rejectwithdraw /withdrawsettings /refunds /approverefund /rejectrefund /depositsettings /nftvalues /announcement /announcementimage /addtask /edittask /settaskcooldown /deletetask /tasks /setwelcome /cancel
**New (admin):** /withdrawmsg /withdrawmsgon /withdrawmsgoff · /maintainpopupon [text] /maintainpopupoff · /channeljoinpopupshow <link> /noneedchanneljoin
**Owner only:** /addadmin /removeadmin /setminwithdraw /setmaxwithdraw /setwithdrawfee /setdepositaddress /setdepositrate /setmindeposit /setmaxdeposit /setnftvalue /confirmdeposit
**New (owner):** /sendcoinuser <telegramId> <amount> · /admindepositmsgon /admindepositmsgoff ·  /verifyuser /unverifyuser

## Channel join popup
Add the bot as **admin** of the channel, then send `/channeljoinpopupshow https://t.me/yourchannel`. Turn it off with `/noneedchanneljoin`. (The old automatic popup from `CHANNEL_ID` is replaced by this command.)

## Keeping Render fast (free plan)
* Add an UptimeRobot monitor on `/api/health` every 5 minutes so the service does not sleep.
* Deploy once, at a quiet time. Every deploy restarts the server.
* If you pass roughly 10+ bot messages per minute, move to the Starter plan.
