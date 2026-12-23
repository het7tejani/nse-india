# Holdings

A portfolio tracker for NSE and BSE stocks, laid out like the old Google Finance portfolio page: a summary band, today's top gainers and losers, a people list, and dense stock rows. Each person registers with an email and password; the portfolio data for every account lives in a private GitHub repository, so nothing depends on a database that can pause.

Inside one account there are people (self, father, sister and so on). The home page combines everyone's holdings into one value, lists the top 10 gainers and top 10 losers by that day's percentage change, and links each person to their own holdings.

A holding's exchange is carried by its stored symbol suffix (`.NS` for NSE, `.BO` for BSE), and the row shows the exchange under the stock name. Broker imports keep the exchange when the file names one.

## Accounts

- **Sign up** needs a name, email, password and the developer code. The code is checked on the server against a salted hash kept in the private data repo (`nse-portfolio/config.json`); it is never in this repository and never sent to the browser.
- **Sign in** needs only email and password.
- Each account gets its own file in the data store and never sees another account's holdings. Sessions are signed cookies (HttpOnly, 30 days) keyed by a secret that also lives in the private data repo.

## Data store

`api/app.js` reads and writes these files through the GitHub Contents API with `GITHUB_TOKEN`:

| Path | Contents |
| --- | --- |
| `nse-portfolio/config.json` | session secret, sign-up code hash, legacy-claim marker |
| `nse-portfolio/users.json` | accounts: id, name, email, salted password hash |
| `nse-portfolio/users/<id>.json` | one account's people, holdings, sales and value snapshots |
| `nse-portfolio/state.json` | the old single-user portfolio, kept as the migration source |

The token needs Contents read and write on the data repo. `DATA_REPO`, `DATA_BRANCH`, `CONFIG_PATH`, `USERS_PATH`, `USER_DIR` and `DATA_PATH` override the defaults if the store moves. Setting `SIGNUP_CODE` in Vercel overrides the stored hash for sign-up, and `SESSION_SECRET` overrides the stored session secret.

The first account that signs up with one of the owner emails listed in `config.json` claims the old single-user portfolio: its holdings, sales and snapshots are copied into that account's first person. `state.json` is never modified, so the old data stays as a backup.

## Quotes

Search suggestions come from Yahoo Finance and show NSE and BSE equities. A selected symbol is stored with its `.NS` or `.BO` suffix, and quotes come from the unofficial Yahoo Finance chart endpoint through `api/quote.js`. Prices refresh on load and every minute while the app is open and the market is open. Delays and rate limits are possible; do not use for trading decisions.

## Deployment

Import this repository into Vercel (Framework Preset: Other; Root Directory: `./`). Leave Build Command and Output Directory empty. Set `GITHUB_TOKEN` in the project settings. GitHub changes deploy automatically after import.

Sector labels are best-effort Yahoo Finance search metadata; unmatched tickers display `Unclassified`. Breakdown percentages use invested value, while current values show priced holdings. The chart accumulates at most one sampled value per trading day when the app is open during market hours and all holdings have current-day quotes. It shows sampled portfolio value, not a closing price or trade-adjusted return.
