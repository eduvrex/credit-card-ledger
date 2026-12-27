# Credit Card Ledger

**When will I be debt-free, and what does it cost me to wait?** Enter your cards and a monthly payment, and the ledger answers both.

The idea came from a friend, who was talking about building credit and thought a lot of people in the US were in debt. Claude, an AI assistant, wrote the code, the tests and most of this page.

![The ledger answering "In 7 months" for $600 a month on the demo cards, next to the three years that paying a fixed $140 a month would take](docs/screenshot.png)

*The screenshot shows the built-in demo data. All names and amounts are made up.*

On the demo cards ($3,750 across three cards):

| Paying each month | Debt-free in | Interest |
| --- | --- | --- |
| $140, today's combined minimums | 3 years 2 months | $1,439.22 |
| $350 | 1 year | $441.85 |
| $600 | 7 months | $258.29 |

At $600 a month, the order you pay the cards in changes the total by $4.72. Paying $600 instead of a fixed $140 a month changes it by $1,180.93. The app shows both numbers side by side.

It runs on your own computer: one Python file using only the standard library, a SQLite database and a plain JavaScript page. There is nothing to install and no build step.

## Why it uses only the standard library

Balances and payment history are sensitive, so the app runs on `127.0.0.1`, keeps everything in one SQLite file and makes no outbound requests, not even for web fonts or analytics. Any Python 3.9+ install can run it without `pip install`, a virtualenv or `node_modules`, and there are no third-party packages to update or audit. To back it up, copy the one database file.

## Features

- **Debt-free date:** how long until every balance is zero, the interest it costs, and how that compares with paying today's minimums as a fixed amount every month. The chart draws both as stairs down to zero.
- **Start from a date:** pick when you want to be done and it finds the smallest whole-dollar payment that gets you there.
- **What to pay this month:** splits the payment across your cards and says why each one gets its share, in this order:
  1. overdue minimums
  2. minimums due within 4 weeks
  3. remaining minimums
  4. bringing each card under a share of its limit that you choose, with stops at 90 / 70 / 50% on the way
  5. the highest rate
- **Cents:** interest is one twelfth of the yearly rate, charged monthly and rounded to the cent on each card. When the balances reach zero, total paid minus the starting balance equals the interest shown.
- **Does the order matter?** Runs the same payment month by month (for up to 50 years) in three orders: highest rate first, credit used then rate, and fullest card first.
- **Overdue bills:** a bill is overdue once its due date has passed without payments that add up to its minimum. Each payment is used once, in due-date order: money paid before a due date covers that bill, money paid after it fills any gap there, and only the rest counts towards the next bill. Bills due before you added the card don't count. "Mark current" overrides the flag until the next due date.
- **One card at a time:** each card has its own payoff calculator and history.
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

You can also load the demo from the **Load demo** button in the header. It asks for confirmation, then replaces whatever is in the current database.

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
node --test              # payoff, planner, chart, due-date and display tests in app.js (Node 18+)
```

The Python tests give each test its own temporary database and start the real request handler on a free port on `127.0.0.1`, so `ledger.sqlite3` is never touched. The Node tests load `app.js` directly and pass dates in explicitly, so month-end, leap-year and year-boundary cases are checked for any day. The payment finder is checked against trying every dollar amount on 40 random sets of cards.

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
| `created_at`, `updated_at` | TEXT | timestamps. The API returns the creation date as `addedOn`. |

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

## Design

One rule for color: teal marks the answer (the months when nothing is owed), and coral marks what is overdue. Everything else is ink on navy. Fonts are the system's own, so the page downloads nothing.

## Privacy

- All data lives in a local SQLite file. Nothing is sent anywhere.
- The server binds to `127.0.0.1` by default, and the browser only sees the database's file name, not its full path.
- `.gitignore` excludes `*.sqlite3`, `*.db`, `*.xlsx`, `*.csv` and `.env*`, so a ledger can't be committed by accident.

## Limitations

- Single user with no authentication. Don't expose it beyond localhost.
- Balances are maintained by hand. There is no bank or statement import, and interest isn't accrued automatically on the stored balance.
- The comparison line marked "Fixed $140.00 a month" (on the demo cards) holds today's combined minimum fixed. Real minimums usually shrink as the balance falls, so paying only the minimum tends to take longer than shown.
- Interest is modelled monthly. Many card issuers charge it daily, so a real statement will differ.
- Amounts are formatted as USD (`en-US`).
- The tests cover the server and the planner, payoff and due-date logic. The page itself is checked by hand in a browser, not by an automated test.
