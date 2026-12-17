# NSE Portfolio

A single-user NSE portfolio tracker. Holdings, sales and daily value samples are stored as one JSON file in a private GitHub repository, so the data is the owner's own and nothing depends on a database that can pause. A passcode unlocks the app. Prices come from Yahoo Finance through a server-side proxy.

## How it works

- **Data store:** `het7tejani/data`, file `nse-portfolio/state.json` (override with `DATA_REPO`, `DATA_PATH`, `DATA_BRANCH`). The Vercel functions read and write it through the GitHub contents API using `GITHUB_TOKEN`. Writes carry the file sha, so a second writer gets a retry instead of overwriting the first.
- **Passcode:** stored only as a salted scrypt hash (`scrypt$N$r$p$salt$hash`) inside that JSON file, never in this repository and never in the browser. Unlocking sets an HttpOnly, Secure, SameSite=Lax cookie signed with a key derived from the hash, valid for 30 days. Changing the passcode signs every device out. Five wrong attempts lock sign-in for 15 minutes.
- **No per-user accounts:** this is a single portfolio with one passcode, by design.

## Endpoints

- `POST /api/auth` — `{action: "setup" | "login" | "logout", passcode}`. `setup` works only while no passcode exists.
- `GET /api/auth` — `{configured, hasPasscode, authenticated}` so the page knows whether to ask for a new passcode or the existing one.
- `GET /api/state` — holdings, sales, snapshots. Needs the session cookie.
- `POST /api/state` — `{op: "add" | "edit" | "delete" | "sell" | "snapshot", ...}`. Needs the session cookie.
- `GET /api/quote?symbols=A.NS,B.NS` — Yahoo Finance chart endpoint via `query1` then `query2`, 60-second cache in the function plus 60 seconds at the Vercel edge, 15-minute stale fallback when Yahoo fails. Unofficial, no API key, can throttle.
- `GET /api/search?q=...` and `GET /api/sector?symbols=...` — Yahoo search metadata, NSE equities only.

## Deploying

1. Vercel project → Settings → Environment Variables → add `GITHUB_TOKEN`: a fine-grained token with **Contents: read and write** on `het7tejani/data` only. Redeploy. The production project has this set as a Secret; any change to it needs a new deployment to take effect.
2. Open the site and set a passcode of at least 8 characters. That writes the hash into the data file and unlocks the app.

Without `GITHUB_TOKEN` the page says so plainly instead of failing at the form.

## Notes

- Symbols must be NSE tickers with the `.NS` suffix, chosen through search. NSE renames tickers over time (TATAMOTORS became TMPV, ZOMATO became ETERNAL), so an old symbol shows a price error until it is re-added.
- Sector labels are best-effort Yahoo metadata; unmatched tickers show `Unclassified`.
- The value chart samples one point per trading day while the app is open during market hours. It is not a closing price and not a trade-adjusted return.
- Quotes are marked delayed in the interface. Yahoo does not publish a delay figure for NSE in its response, so treat the prices as indicative, not for trading.
