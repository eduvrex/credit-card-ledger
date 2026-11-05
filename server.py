from __future__ import annotations

import argparse
import datetime
import json
import os
import sqlite3
import uuid
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlparse


BASE_DIR = Path(__file__).resolve().parent
# Override with --db or the LEDGER_DB environment variable.
DB_PATH = Path(os.environ.get("LEDGER_DB", BASE_DIR / "ledger.sqlite3")).expanduser().resolve()
HOST = "127.0.0.1"
PORT = int(os.environ.get("LEDGER_PORT", "8000"))
# Only the front-end files are served; the database and anything else in the folder are not.
STATIC_FILES = {"/", "/index.html", "/app.js", "/styles.css"}


def make_demo_payload() -> tuple[list[dict], list[dict], list[dict]]:
    """Obviously fake sample data. Payment dates are relative to today so the charts have data."""
    today = datetime.date.today()

    def days_ago(days: int) -> str:
        return (today - datetime.timedelta(days=days)).isoformat()

    cards = [
        {
            "id": str(uuid.uuid4()),
            "name": "Demo Visa",
            "issuer": "Example Bank",
            "balance": 2400.0,
            "minimum_payment": 80.0,
            "due_day": 18,
            "credit_limit": 6000.0,
            "apr": 22.0,
        },
        {
            "id": str(uuid.uuid4()),
            "name": "Demo Mastercard",
            "issuer": "Sample Credit Union",
            "balance": 900.0,
            "minimum_payment": 35.0,
            "due_day": 24,
            "credit_limit": 4000.0,
            "apr": 19.0,
        },
        {
            "id": str(uuid.uuid4()),
            "name": "Demo Store Card",
            "issuer": "Placeholder Financial",
            "balance": 450.0,
            "minimum_payment": 25.0,
            "due_day": 7,
            "credit_limit": 1000.0,
            "apr": 28.0,
        },
    ]

    # The two most recent payments cover this cycle's minimums, so those cards show as current;
    # the store card has no recent payment, so it shows as overdue (unless today is its due day).
    payments = [
        {"card_id": cards[0]["id"], "amount": 150.0, "payment_date": days_ago(1), "note": "Extra payment"},
        {"card_id": cards[1]["id"], "amount": 60.0, "payment_date": days_ago(1), "note": "Autopay"},
        {"card_id": cards[1]["id"], "amount": 60.0, "payment_date": days_ago(31), "note": "Autopay"},
        {"card_id": cards[0]["id"], "amount": 100.0, "payment_date": days_ago(36), "note": ""},
        {"card_id": cards[2]["id"], "amount": 40.0, "payment_date": days_ago(50), "note": ""},
        {"card_id": cards[0]["id"], "amount": 120.0, "payment_date": days_ago(70), "note": ""},
        {"card_id": cards[1]["id"], "amount": 60.0, "payment_date": days_ago(95), "note": "Autopay"},
        {"card_id": cards[0]["id"], "amount": 80.0, "payment_date": days_ago(130), "note": ""},
    ]

    fees = [
        {"card_id": cards[2]["id"], "amount": 30.0, "fee_date": days_ago(20), "fee_type": "late_fee", "note": "Demo late fee"},
    ]

    for row in payments + fees:
        row["id"] = str(uuid.uuid4())

    return cards, payments, fees


def migrate_db() -> None:
    """Apply incremental schema changes that are safe to run repeatedly."""
    with get_connection() as connection:
        fee_cols = {row[1] for row in connection.execute("PRAGMA table_info(fees)")}
        if "balance_adjusted" not in fee_cols:
            connection.execute(
                "ALTER TABLE fees ADD COLUMN balance_adjusted INTEGER NOT NULL DEFAULT 1"
            )
        card_cols = {row[1] for row in connection.execute("PRAGMA table_info(cards)")}
        if "overdue_cleared_through" not in card_cols:
            connection.execute(
                "ALTER TABLE cards ADD COLUMN overdue_cleared_through TEXT"
            )


def get_connection() -> sqlite3.Connection:
    connection = sqlite3.connect(DB_PATH)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    return connection


def init_db() -> None:
    with get_connection() as connection:
        connection.executescript(
            """
            CREATE TABLE IF NOT EXISTS cards (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                issuer TEXT NOT NULL,
                balance REAL NOT NULL,
                minimum_payment REAL NOT NULL,
                due_day INTEGER NOT NULL CHECK(due_day BETWEEN 1 AND 31),
                credit_limit REAL,
                apr REAL,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS payments (
                id TEXT PRIMARY KEY,
                card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
                amount REAL NOT NULL CHECK(amount > 0),
                payment_date TEXT NOT NULL,
                note TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS fees (
                id TEXT PRIMARY KEY,
                card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
                amount REAL NOT NULL CHECK(amount > 0),
                fee_date TEXT NOT NULL,
                fee_type TEXT NOT NULL DEFAULT 'late_fee',
                note TEXT NOT NULL DEFAULT '',
                balance_adjusted INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            """
        )


def read_state() -> dict:
    with get_connection() as connection:
        cards = [
            {
                "id": row["id"],
                "name": row["name"],
                "issuer": row["issuer"],
                "balance": row["balance"],
                "minimumPayment": row["minimum_payment"],
                "dueDay": row["due_day"],
                "creditLimit": row["credit_limit"],
                "apr": row["apr"],
                "overdueClearedThrough": row["overdue_cleared_through"],
            }
            for row in connection.execute(
                """
                SELECT id, name, issuer, balance, minimum_payment, due_day, credit_limit, apr,
                       overdue_cleared_through
                FROM cards
                ORDER BY LOWER(name), id
                """
            )
        ]

        payments = [
            {
                "id": row["id"],
                "cardId": row["card_id"],
                "amount": row["amount"],
                "date": row["payment_date"],
                "note": row["note"],
            }
            for row in connection.execute(
                """
                SELECT id, card_id, amount, payment_date, note
                FROM payments
                ORDER BY payment_date DESC, created_at DESC
                """
            )
        ]

        fees = [
            {
                "id": row["id"],
                "cardId": row["card_id"],
                "amount": row["amount"],
                "date": row["fee_date"],
                "type": row["fee_type"],
                "note": row["note"],
                "balanceAdjusted": bool(row["balance_adjusted"]),
            }
            for row in connection.execute(
                """
                SELECT id, card_id, amount, fee_date, fee_type, note, balance_adjusted
                FROM fees
                ORDER BY fee_date DESC, created_at DESC
                """
            )
        ]

    # Only the file name is exposed to the browser, not the full local path.
    return {"cards": cards, "payments": payments, "fees": fees, "dbPath": DB_PATH.name}


def upsert_card(payload: dict) -> None:
    card_id = payload.get("id") or str(uuid.uuid4())
    name = str(payload.get("name", "")).strip()
    issuer = str(payload.get("issuer", "")).strip()
    balance = round(float(payload.get("balance", 0)), 2)
    minimum_payment = round(float(payload.get("minimumPayment", 0)), 2)
    due_day = int(payload.get("dueDay", 1))
    credit_limit = payload.get("creditLimit")
    apr = payload.get("apr")

    if not name or not issuer:
        raise ValueError("Card name and issuer are required.")
    if due_day < 1 or due_day > 31:
        raise ValueError("Due day must be between 1 and 31.")
    if balance < 0 or minimum_payment < 0:
        raise ValueError("Balance and minimum payment must be zero or greater.")

    credit_limit = None if credit_limit in ("", None) else round(float(credit_limit), 2)
    apr = None if apr in ("", None) else round(float(apr), 2)

    with get_connection() as connection:
        connection.execute(
            """
            INSERT INTO cards (id, name, issuer, balance, minimum_payment, due_day, credit_limit, apr, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
            ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                issuer = excluded.issuer,
                balance = excluded.balance,
                minimum_payment = excluded.minimum_payment,
                due_day = excluded.due_day,
                credit_limit = excluded.credit_limit,
                apr = excluded.apr,
                updated_at = CURRENT_TIMESTAMP
            """,
            (card_id, name, issuer, balance, minimum_payment, due_day, credit_limit, apr),
        )


def clear_overdue(card_id: str) -> None:
    today = datetime.date.today().isoformat()
    with get_connection() as connection:
        cursor = connection.execute(
            "UPDATE cards SET overdue_cleared_through = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
            (today, card_id),
        )
        if cursor.rowcount == 0:
            raise ValueError("Card not found.")


def delete_card(card_id: str) -> None:
    with get_connection() as connection:
        cursor = connection.execute("DELETE FROM cards WHERE id = ?", (card_id,))
        if cursor.rowcount == 0:
            raise ValueError("Card not found.")


def add_payment(payload: dict) -> None:
    payment_id = str(uuid.uuid4())
    card_id = str(payload.get("cardId", "")).strip()
    amount = round(float(payload.get("amount", 0)), 2)
    payment_date = str(payload.get("date", "")).strip()
    note = str(payload.get("note", "")).strip()

    if not card_id:
        raise ValueError("Choose a card for the payment.")
    if amount <= 0:
        raise ValueError("Payment amount must be greater than zero.")
    if not payment_date:
        raise ValueError("Payment date is required.")

    with get_connection() as connection:
        row = connection.execute("SELECT balance FROM cards WHERE id = ?", (card_id,)).fetchone()
        if row is None:
            raise ValueError("Card not found for this payment.")

        next_balance = max(0.0, round(float(row["balance"]) - amount, 2))
        connection.execute(
            """
            INSERT INTO payments (id, card_id, amount, payment_date, note)
            VALUES (?, ?, ?, ?, ?)
            """,
            (payment_id, card_id, amount, payment_date, note),
        )
        connection.execute(
            """
            UPDATE cards
            SET balance = ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
            """,
            (next_balance, card_id),
        )


def delete_payment(payment_id: str) -> None:
    with get_connection() as connection:
        payment = connection.execute(
            "SELECT id, card_id, amount FROM payments WHERE id = ?",
            (payment_id,),
        ).fetchone()
        if payment is None:
            raise ValueError("Payment not found.")

        card = connection.execute(
            "SELECT balance FROM cards WHERE id = ?",
            (payment["card_id"],),
        ).fetchone()

        if card is not None:
            restored_balance = round(float(card["balance"]) + float(payment["amount"]), 2)
            connection.execute(
                """
                UPDATE cards
                SET balance = ?, updated_at = CURRENT_TIMESTAMP
                WHERE id = ?
                """,
                (restored_balance, payment["card_id"]),
            )

        connection.execute("DELETE FROM payments WHERE id = ?", (payment_id,))


def load_demo_data() -> None:
    """Replace everything in the database with the demo payload."""
    cards, payments, fees = make_demo_payload()
    with get_connection() as connection:
        connection.execute("DELETE FROM fees")
        connection.execute("DELETE FROM payments")
        connection.execute("DELETE FROM cards")

        for card in cards:
            connection.execute(
                """
                INSERT INTO cards (id, name, issuer, balance, minimum_payment, due_day, credit_limit, apr)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    card["id"],
                    card["name"],
                    card["issuer"],
                    card["balance"],
                    card["minimum_payment"],
                    card["due_day"],
                    card["credit_limit"],
                    card["apr"],
                ),
            )

        for payment in payments:
            connection.execute(
                """
                INSERT INTO payments (id, card_id, amount, payment_date, note)
                VALUES (?, ?, ?, ?, ?)
                """,
                (
                    payment["id"],
                    payment["card_id"],
                    payment["amount"],
                    payment["payment_date"],
                    payment["note"],
                ),
            )

        for fee in fees:
            connection.execute(
                """
                INSERT INTO fees (id, card_id, amount, fee_date, fee_type, note)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (fee["id"], fee["card_id"], fee["amount"], fee["fee_date"], fee["fee_type"], fee["note"]),
            )


def add_fee(payload: dict) -> None:
    fee_id = str(uuid.uuid4())
    card_id = str(payload.get("cardId", "")).strip()
    amount = round(float(payload.get("amount", 0)), 2)
    fee_date = str(payload.get("date", "")).strip()
    fee_type = str(payload.get("type", "late_fee")).strip()
    note = str(payload.get("note", "")).strip()
    adjust_balance = bool(payload.get("adjustBalance", True))

    if not card_id:
        raise ValueError("Choose a card for the fee.")
    if amount <= 0:
        raise ValueError("Fee amount must be greater than zero.")
    if not fee_date:
        raise ValueError("Fee date is required.")

    with get_connection() as connection:
        row = connection.execute("SELECT balance FROM cards WHERE id = ?", (card_id,)).fetchone()
        if row is None:
            raise ValueError("Card not found.")

        connection.execute(
            "INSERT INTO fees (id, card_id, amount, fee_date, fee_type, note, balance_adjusted) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (fee_id, card_id, amount, fee_date, fee_type, note, int(adjust_balance)),
        )
        if adjust_balance:
            new_balance = round(float(row["balance"]) + amount, 2)
            connection.execute(
                "UPDATE cards SET balance = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                (new_balance, card_id),
            )


def delete_fee(fee_id: str) -> None:
    with get_connection() as connection:
        fee = connection.execute(
            "SELECT id, card_id, amount, balance_adjusted FROM fees WHERE id = ?", (fee_id,)
        ).fetchone()
        if fee is None:
            raise ValueError("Fee not found.")

        if fee["balance_adjusted"]:
            card = connection.execute(
                "SELECT balance FROM cards WHERE id = ?", (fee["card_id"],)
            ).fetchone()
            if card is not None:
                restored = round(float(card["balance"]) - float(fee["amount"]), 2)
                connection.execute(
                    "UPDATE cards SET balance = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                    (max(0.0, restored), fee["card_id"]),
                )

        connection.execute("DELETE FROM fees WHERE id = ?", (fee_id,))


class FinanceHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(BASE_DIR), **kwargs)

    def do_GET(self) -> None:
        path = urlparse(self.path).path
        if path == "/api/state":
            self.send_json(read_state())
            return
        if path not in STATIC_FILES:
            self.send_error(HTTPStatus.NOT_FOUND)
            return
        super().do_GET()

    def do_HEAD(self) -> None:
        if urlparse(self.path).path not in STATIC_FILES:
            self.send_error(HTTPStatus.NOT_FOUND)
            return
        super().do_HEAD()

    def do_POST(self) -> None:
        path = urlparse(self.path).path
        try:
            if path == "/api/cards":
                upsert_card(self.read_json_body())
                self.send_json(read_state())
                return
            if path == "/api/payments":
                add_payment(self.read_json_body())
                self.send_json(read_state())
                return
            if path == "/api/fees":
                add_fee(self.read_json_body())
                self.send_json(read_state())
                return
            if path == "/api/demo":
                load_demo_data()
                self.send_json(read_state())
                return
            if path.startswith("/api/cards/") and path.endswith("/clear-overdue"):
                card_id = unquote(path.removeprefix("/api/cards/").removesuffix("/clear-overdue"))
                clear_overdue(card_id)
                self.send_json(read_state())
                return
        except json.JSONDecodeError:  # subclass of ValueError, so it must be caught first
            self.send_json({"error": "Invalid JSON payload."}, status=HTTPStatus.BAD_REQUEST)
            return
        except ValueError as error:
            self.send_json({"error": str(error)}, status=HTTPStatus.BAD_REQUEST)
            return

        self.send_json({"error": "Route not found."}, status=HTTPStatus.NOT_FOUND)

    def do_DELETE(self) -> None:
        path = urlparse(self.path).path
        try:
            if path.startswith("/api/cards/"):
                delete_card(unquote(path.removeprefix("/api/cards/")))
                self.send_json(read_state())
                return
            if path.startswith("/api/payments/"):
                delete_payment(unquote(path.removeprefix("/api/payments/")))
                self.send_json(read_state())
                return
            if path.startswith("/api/fees/"):
                delete_fee(unquote(path.removeprefix("/api/fees/")))
                self.send_json(read_state())
                return
        except ValueError as error:
            self.send_json({"error": str(error)}, status=HTTPStatus.BAD_REQUEST)
            return

        self.send_json({"error": "Route not found."}, status=HTTPStatus.NOT_FOUND)

    def read_json_body(self) -> dict:
        length = int(self.headers.get("Content-Length", "0"))
        raw_body = self.rfile.read(length) if length else b"{}"
        return json.loads(raw_body.decode("utf-8"))

    def send_json(self, payload: dict, status: HTTPStatus = HTTPStatus.OK) -> None:
        data = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, format: str, *args) -> None:
        return


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Local-first credit card ledger.")
    parser.add_argument("--db", help="SQLite file to use (default: ledger.sqlite3 next to server.py, or $LEDGER_DB)")
    parser.add_argument("--host", default=HOST, help=f"interface to bind (default: {HOST})")
    parser.add_argument("--port", type=int, default=PORT, help=f"port to listen on (default: {PORT}, or $LEDGER_PORT)")
    parser.add_argument("--demo", action="store_true", help="replace ALL data in the database with demo data before serving")
    return parser.parse_args()


def main() -> None:
    global DB_PATH
    args = parse_args()
    if args.db:
        DB_PATH = Path(args.db).expanduser().resolve()

    init_db()
    migrate_db()
    if args.demo:
        load_demo_data()
        print("Loaded demo data (existing cards, payments and fees were replaced).")

    server = ThreadingHTTPServer((args.host, args.port), FinanceHandler)
    print(f"Serving Credit Card Ledger at http://{args.host}:{args.port}")
    print(f"SQLite database: {DB_PATH}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
