# Credit Card Ledger

A local-first personal credit card ledger. It tracks balances, minimum payments, due dates, APRs, credit limits, payments and fees, and uses that data to plan where next month's payment money should go.

It is a single Python file using only the standard library, a SQLite database and a vanilla JavaScript front end. There is nothing to install and no build step, and your data never leaves your machine.

![Credit Card Ledger dashboard with demo data](docs/screenshot.png)

*The screenshot shows the built-in demo data. All names and amounts are made up.*

## Why stdlib-only and local-first

- **Your data stays private.** Balances and payment history are sensitive. The app runs on `127.0.0.1`, stores everything in one SQLite file and makes no outbound requests: no CDN, no web fonts, no analytics.
- **It's easy to run.** Any Python 3.9+ install can run it without `pip install`, a virtualenv or `node_modules`.
- **It's easy to own.** Backing up means copying one file. There are no third-party dependencies to update or audit.

## Features

- **Dashboard:** total balance, minimums due this cycle, combined utilization and monthly interest cost, with a callout showing how much to pay to reach the next utilization milestone (90 / 70 / 50 / 30%).
- **Charts:** utilization per card against a 30% marker, and payments vs. fees for the last six months. Both are drawn as hand-built SVG with no chart library.
- **Overdue detection:** a bill is overdue once its due date has passed without payments that add up to its minimum. Each payment is used once, in due-date order: money paid before a due date covers that bill, money paid after it fills any gap there, and only the rest counts towards the next bill. The "Mark current" button overrides the overdue flag until the next due date.
- **Payment planner:** splits a monthly budget across cards in priority order:
  1. overdue minimums
  2. minimums due within 4 weeks
  3. remaining minimums
  4. paying balances down below utilization thresholds, up to a target you choose
  5. the highest-APR balance
- **Portfolio payoff lab:** runs the budget month by month (for up to 50 years) under three strategies (Hybrid, Avalanche, Utilization-first) and compares time to payoff, total interest and 12-month utilization.
- **Per-card payoff calculator:** months to payoff, payoff date, total interest and a balance curve for any monthly payment.
- **Payments and fees:** logging a payment lowers the balance, and undoing it restores the balance. A payment can't be larger than the card's current balance, so an undo always restores the exact amount. A fee can either be added to the balance or recorded only, for fees the statement balance already includes.
- **Export:** downloads the current ledger as a JSON snapshot.

## Running it

Requires Python 3.9 or newer. No other dependencies.

```bash
git clone https://github.com/eduvrex/credit-card-ledger.git
cd credit-card-ledger
python3 server.py
```

Open <http://127.0.0.1:8000>. On first run the server creates `ledger.sqlite3` next to `server.py` with an empty schema.

Always open the app through the server. Opening `index.html` straight from disk won't work, because the page needs the JSON API.

### Options

| Flag | Env var | Default | Meaning |
| --- | --- | --- | --- |
| `--db PATH` | `LEDGER_DB` | `./ledger.sqlite3` (next to `server.py`) | SQLite file to use |
| `--port N` | `LEDGER_PORT` | `8000` | Port to listen on |
| `--host ADDR` | | `127.0.0.1` | Interface to bind. Keep it on localhost because there is no authentication. |
| `--demo` | | off | Replace **all** data in the database with demo data, then serve |

### Demo data

To try the app without entering anything, point it at a separate database so your real data is never touched:

```bash
python3 server.py --db demo.sqlite3 --demo
```

The demo has three obviously fake cards ("Demo Visa", "Demo Mastercard", "Demo Store Card"), several months of payments dated relative to today, and one late fee. One card is overdue on purpose so you can see that state.

You can also load the demo from the **Demo** button in the header. It asks for confirmation, then replaces whatever is in the current database.

### Resetting

Stop the server and delete the database file. The next start creates a fresh, empty schema.

```bash
rm ledger.sqlite3        # or demo.sqlite3, or whatever --db pointed at
```

To back up, copy the `.sqlite3` file somewhere safe. The **Export** button saves a JSON snapshot, but the app has no importer yet.

## Running the tests

Two suites, both with no dependencies beyond the interpreters:

```bash
python3 -m unittest -v   # server, database, API and static-file tests (Python 3.9+)
node --test              # planner, payoff, due-date and display tests in app.js (Node 18+)
```

The Python tests give each test its own temporary database and start the real request handler on a free port on `127.0.0.1`, so `ledger.sqlite3` is never touched. The Node tests load `app.js` directly and pass dates in explicitly, so month-end, leap-year and year-boundary cases are checked for any day.

GitHub Actions runs both suites on every push and pull request (`.github/workflows/ci.yml`), and starts the server with demo data to check that the page and the API respond.

## Data model

SQLite with foreign keys enforced. Deleting a card also deletes its payments and fees.

**`cards`**

| Column | Type | Notes |
| --- | --- | --- |
| `id` | TEXT PK | UUID |
| `name`, `issuer` | TEXT | required |
| `balance` | REAL | current balance, kept up to date by payments and fees |
| `minimum_payment` | REAL | |
| `due_day` | INTEGER | 1–31. Clamped to the last day of short months. |
| `credit_limit`, `apr` | REAL | optional; utilization and interest features need them |
| `overdue_cleared_through` | TEXT | date set by "Mark current" |
| `created_at`, `updated_at` | TEXT | timestamps |

**`payments`**: `id`, `card_id` → `cards.id`, `amount` (> 0), `payment_date`, `note`, `created_at`

**`fees`**: `id`, `card_id` → `cards.id`, `amount` (> 0), `fee_date`, `fee_type` (`late_fee`, `annual_fee`, `interest`, `other`), `note`, `balance_adjusted` (whether the fee was added to the balance), `created_at`

The schema is created with `CREATE TABLE IF NOT EXISTS`. `migrate_db()` adds newer columns to older databases, and it is safe to run on every start.

## API

JSON over HTTP. Every successful write returns the full updated state, which is the same shape as `GET /api/state`, so the front end re-renders from a single source of truth. Errors come back as `{"error": "..."}` with one of these statuses:

| Status | When |
| --- | --- |
| `400` | Invalid JSON, a body that is not a JSON object, or a value that fails validation. The message names the field. |
| `404` | An id that does not exist: `/api/cards/{id}`, `/api/payments/{id}`, `/api/fees/{id}`, or a `cardId` in the body. |
| `413` | A request body over 64 KB. |
| `500` | Something unexpected. The details go to the terminal, not to the browser. |

### Validation rules

- **Money** (balances, minimums, credit limits, payments, fees): a number or numeric text with at most two decimal places, no more than $100,000,000. Balances and minimums may be zero; payments and fees must be above zero. A payment can't exceed the card's current balance.
- **APR:** 0 to 100, and zero is allowed. **Credit limit:** above zero when given.
- **Due day:** a whole number from 1 to 31. Short months use their last day.
- **Dates:** real calendar dates in `YYYY-MM-DD` form.
- **Text:** card name and issuer up to 80 characters, notes up to 60. Names can't be blank or non-text.
- **Fee type:** one of `late_fee`, `annual_fee`, `interest`, `other`. **`adjustBalance`:** `true` or `false`, defaulting to `true`.
- **Card id** (when you supply one): 1 to 64 letters, digits, `-` or `_`.

| Method | Path | Body | Effect |
| --- | --- | --- | --- |
| `GET` | `/api/state` | | All cards, payments and fees, plus the database file name |
| `POST` | `/api/cards` | `{id?, name, issuer, balance, minimumPayment, dueDay, creditLimit?, apr?}` | Create a card, or update it if `id` exists |
| `DELETE` | `/api/cards/{id}` | | Delete a card and its history |
| `POST` | `/api/cards/{id}/clear-overdue` | | Mark the card current for this cycle |
| `POST` | `/api/payments` | `{cardId, amount, date, note?}` | Log a payment and lower the balance |
| `DELETE` | `/api/payments/{id}` | | Undo a payment and restore the balance |
| `POST` | `/api/fees` | `{cardId, amount, date, type, note?, adjustBalance}` | Log a fee and, if `adjustBalance` is true, add it to the balance |
| `DELETE` | `/api/fees/{id}` | | Remove a fee and reverse its balance change |
| `POST` | `/api/demo` | | Replace all data with demo data |

Static files are served from an allowlist (`/`, `/index.html`, `/app.js`, `/styles.css`). Every other path returns 404, so the database can't be downloaded over HTTP.

## Project structure

```
.
├── server.py          # HTTP server, JSON API, SQLite schema + migrations, demo data, CLI flags
├── index.html         # page layout and forms
├── app.js             # rendering, charts, planner and payoff simulations (vanilla JS, no build)
├── styles.css         # styling (system fonts, no external assets)
├── tests/             # unittest (server, database, API, static files) and node:test (app.js)
├── .github/workflows/ci.yml
└── docs/
    └── screenshot.png
```

## Privacy

- All data lives in a local SQLite file. Nothing is sent anywhere.
- The server binds to `127.0.0.1` by default, and the browser only sees the database's file name, not its full path.
- `.gitignore` excludes `*.sqlite3`, `*.db`, `*.xlsx`, `*.csv` and `.env*`, so a ledger can't be committed by accident.

## Limitations

- Single user with no authentication. Don't expose it beyond localhost.
- Balances are maintained by hand. There is no bank or statement import, and interest isn't accrued automatically on the stored balance.
- Amounts are formatted as USD (`en-US`).
- The tests cover the server and the planner, payoff and due-date logic. The page itself is checked by hand in a browser, not by an automated test.
