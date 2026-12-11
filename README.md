# Nova key bot

A Discord bot that hands out keys, plus a small web API that your Lua script asks "is this key good?".

```
Discord member --/getkey--> bot --creates key--> database (data/db.json)
Roblox player  --types key in the script--> your web API --checks the database--> yes / no (+ expiry)
```

What it does

* **Free keys** with `/getkey` (one active key per person, cooldown, account-age check)
* **Premium and lifetime keys** that staff create with `/admin genkey` (the timer can start at the first use)
* **Device lock (HWID)**: a key works on the first device that uses it; members can move it with `/resethwid` (limited per month)
* **Staff tools**: revoke, extend, blacklist, look up, statistics, a button panel for a "get your key" channel
* **Safe by default**: every reply with a key is private (ephemeral), device ids are stored hashed, wrong keys are rate limited
* Optional: the server can hand out your script only to valid keys

## What you need

* Node.js 18 or newer (https://nodejs.org)
* A Discord account (you create the bot yourself, it takes 3 minutes)
* A place where this keeps running and that players' computers can reach over the internet (see step 4)

## 1. Create the Discord bot

1. Go to https://discord.com/developers/applications and press **New Application**.
2. Left side **Bot** -> **Reset Token** -> copy the token. *Keep it secret - whoever has it controls your bot.* You do **not** need any privileged intents.
3. Left side **General Information** -> copy the **Application ID**.
4. Left side **OAuth2 -> URL Generator**: tick `bot` and `applications.commands`. Under bot permissions tick **View Channels**, **Send Messages** and **Embed Links**. Open the generated link and add the bot to your server.
5. In Discord turn on **Settings -> Advanced -> Developer Mode**, then right click your server -> **Copy Server ID**.

## 2. Install and configure

```
cd nova-key-bot
npm install
copy .env.example .env      (on Mac/Linux: cp .env.example .env)
```

Open `.env` and fill in at least `DISCORD_TOKEN`, `CLIENT_ID`, `GUILD_ID` and `ADMIN_ROLE_IDS` (the role ids of your staff). Every setting is explained inside the file.

```
npm test      # checks the key logic and the API (works without a token)
npm start
```

You should see `logged in as ...` and `registered 8 commands in your server`.

## 3. Staff setup in Discord

* `/admin` is hidden from regular members. If your staff role cannot see it: **Server Settings -> Integrations -> your bot -> /admin** and allow the role.
* Make a channel such as `#get-key` and run **`/admin panel`** in it. The bot posts a message with the buttons *Get key*, *My key*, *Reset device* and *How to use*. Members only see their own answers.

## 4. Make the API reachable (important)

The Lua script has to reach the API from the player's computer, so `localhost` is not enough. Pick one:

* **A hosting service** (Railway, Render, Fly.io, a small VPS...). Upload this folder, set the `.env` values as environment variables, set `TRUST_PROXY=true`. Pick a plan that **does not go to sleep** - a sleeping server means "can't reach the key server" for your users. These services give you an `https://` address.
* **Your own PC** for testing: install `cloudflared` and run `cloudflared tunnel --url http://localhost:3000`. It prints an `https://...trycloudflare.com` address. (That address changes every time unless you set up a named tunnel, and your PC has to stay on.)

Put the final address in `.env` as `PUBLIC_URL=https://your-address` (no slash at the end). The bot then shows members the right instructions.

Quick test in a browser: `https://your-address/api/ping` should answer `{"ok":true,...}`.

## 5. Connect the Nova UI script

In the script, call the key system with your server instead of fixed keys:

```lua
local keyOk = Library.KeySystem({
    Title = "Nova UI",
    Api = "https://your-address/api",     -- the bot's web API
    SaveKey = true,                       -- remembers the key; the server still re-checks it on every launch
    GetKeyLink = "https://discord.gg/your-invite",   -- optional "Get key" button (copies the link)
})
```

What happens: the player types a key -> the script sends the key and a device id to `/api/validate` -> the server answers yes/no together with the expiry date and a message (expired, revoked, wrong device...). The window shows that message. When the key is revoked or expires, the script stops accepting it the next time it starts.

## Commands

| Command | Who | What it does |
| --- | --- | --- |
| `/getkey` | everyone | gives the free key (or shows the one you already have) |
| `/mykey` | everyone | shows your key, status and expiry |
| `/resethwid` | everyone | unlocks your key from the old device (limited: cooldown + per month) |
| `/redeem key` | everyone | links a key you got from staff to your account |
| `/admin genkey` | staff | creates 1-50 keys: type, hours, lifetime, start-on-first-use, owner, note |
| `/admin revoke` / `unrevoke` | staff | disables / enables a key (with a reason the user sees) |
| `/admin extend` | staff | adds hours to a key |
| `/admin wipehwid` | staff | unlocks any key from its device |
| `/admin blacklist` / `unblacklist` | staff | blocks / unblocks all keys of a member |
| `/admin lookup` | staff | everything about a key or a member |
| `/admin stats` | staff | totals: active, expired, revoked, locked, checks |
| `/admin deletekey` | staff | removes a key completely |
| `/admin panel` | staff | posts the button panel in the current channel |

## Settings worth knowing (`.env`)

* `FREE_KEY_HOURS` - how long `/getkey` keys last (24 = one day)
* `GETKEY_COOLDOWN_MINUTES` - 1440 means one new free key per day
* `MIN_ACCOUNT_AGE_DAYS` - blocks brand-new throw-away accounts
* `REQUIRE_HWID` - `false` turns the device lock off
* `HWID_RESET_COOLDOWN_HOURS`, `HWID_RESETS_PER_MONTH` - how often members can move their key
* `RATE_LIMIT_PER_MINUTE`, `FAIL_LIMIT` - protection against guessing

## Protected script (optional, the strong option)

A key window **inside** a script can always be removed by someone who has the script. The only real protection is not giving the script to people without a key:

1. Put your script at `payload/NovaUI.lua` and set `SERVE_SCRIPT=true`.
2. In that script set `REQUIRE_KEY = false` (the server already checked the key).
3. Give users only this small loader:

```lua
getgenv().NovaKey = "NOVA-XXXX-XXXX-XXXX-XXXX"   -- the key from Discord
local API = "https://your-address/api"
local HS = game:GetService("HttpService")
local id = (gethwid and gethwid()) or game:GetService("RbxAnalyticsService"):GetClientId()
loadstring(game:HttpGet(API .. "/script?key=" .. HS:UrlEncode(getgenv().NovaKey) .. "&hwid=" .. HS:UrlEncode(id)))()
```

Without a valid key the server answers `403` and sends nothing.

## Good to know

* **Back up `data/db.json`** - it is the whole database (keys, owners, blacklists). Device ids are stored as hashes, Discord ids as plain ids.
* Never put the bot token in the Lua script or share your `.env`.
* Use HTTPS. Keys travel in the web address, so plain http would show them to anyone on the same network.
* If the key server is down, the script says "Couldn't reach the key server" and does not let anyone in.

## Files

```
src/index.js    starts everything
src/bot.js      Discord commands, buttons, staff tools
src/api.js      the web API (/api/validate, /api/script, /api/ping)
src/keys.js     all key rules (create, check, device lock, expiry, revoke...)
src/store.js    the small JSON database
src/config.js   reads .env
test/selftest.js  offline tests (npm test)
```
