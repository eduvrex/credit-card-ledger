from __future__ import annotations

import argparse
import datetime
import json
import os
import re
import socketserver
import sqlite3
import sys
import traceback
import uuid
from contextlib import contextmanager
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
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

# Input limits. The browser form enforces the same text lengths.
MAX_BODY_BYTES = 64 * 1024
MAX_NAME_LENGTH = 80
MAX_NOTE_LENGTH = 60
MAX_ID_LENGTH = 64
MAX_AMOUNT = Decimal("100000000")
FEE_TYPES = ("late_fee", "annual_fee", "interest", "other")
CENT = Decimal("0.01")
ID_PATTERN = re.compile(r"[A-Za-z0-9_-]{1,64}")
DATE_PATTERN = re.compile(r"\d{4}-\d{2}-\d{2}")
DUE_DAY_PATTERN = re.compile(r"\d{1,2}")
_MISSING = object()

SCHEMA_STATEMENTS = (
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
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS payments (
        id TEXT PRIMARY KEY,
        card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
        amount REAL NOT NULL CHECK(amount > 0),
        payment_date TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS fees (
        id TEXT PRIMARY KEY,
        card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
        amount REAL NOT NULL CHECK(amount > 0),
        fee_date TEXT NOT NULL,
        fee_type TEXT NOT NULL DEFAULT 'late_fee',
        note TEXT NOT NULL DEFAULT '',
        balance_adjusted INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
    """,
)


class ApiError(ValueError):
    """A problem the client caused. The message is safe to show in the page."""

    def __init__(self, message: str, status: HTTPStatus = HTTPStatus.BAD_REQUEST):
        super().__init__(message)
        self.status = status


def not_found(message: str) -> ApiError:
    return ApiError(message, HTTPStatus.NOT_FOUND)


# ── Input validation ────────────────────────────────────────────────────────────

def _is_blank(value) -> bool:
    return value is None or (isinstance(value, str) and not value.strip())


def to_decimal(value, label: str) -> Decimal:
    """Read a JSON number or numeric text as an exact, finite Decimal."""
    if isinstance(value, bool) or not isinstance(value, (int, float, str)):
        raise ApiError(f"{label} must be a number.")
    if isinstance(value, float):
        if value != value or value in (float("inf"), float("-inf")):
            raise ApiError(f"{label} must be a number.")
        text = repr(value)
    else:
        text = str(value).strip()
    try:
        number = Decimal(text)
    except InvalidOperation:
        raise ApiError(f"{label} must be a number.") from None
    if not number.is_finite():
        raise ApiError(f"{label} must be a number.")
    return number


def parse_decimal_field(value, label: str, *, low: Decimal, high: Decimal, rule: str,
                        strict_low: bool = False) -> Decimal:
    """Validate a money or rate field. Values with more than two decimals are rejected, not rounded."""
    if _is_blank(value):
        raise ApiError(f"{label} is required.")
    number = to_decimal(value, label)
    if number < low or (strict_low and number == low) or number > high:
        raise ApiError(f"{label} must be {rule}.")
    if number != number.quantize(CENT):
        raise ApiError(f"{label} can have at most two decimal places.")
    return number


def parse_optional_decimal_field(value, label: str, **limits) -> Decimal | None:
    if _is_blank(value):
        return None
    return parse_decimal_field(value, label, **limits)


def amount_field(value, label: str = "Amount") -> Decimal:
    return parse_decimal_field(
        value, label, low=Decimal("0"), high=MAX_AMOUNT, strict_low=True,
        rule=f"greater than zero and no more than ${MAX_AMOUNT:,.0f}",
    )


def balance_field(value, label: str) -> Decimal:
    return parse_decimal_field(
        value, label, low=Decimal("0"), high=MAX_AMOUNT,
        rule=f"zero or greater and no more than ${MAX_AMOUNT:,.0f}",
    )


def parse_due_day(value) -> int:
    message = "Due day must be a whole number from 1 to 31."
    if _is_blank(value):
        raise ApiError("Due day is required.")
    if isinstance(value, bool):
        raise ApiError(message)
    if isinstance(value, float):
        if not value.is_integer():
            raise ApiError(message)
        value = int(value)
    if isinstance(value, str):
        text = value.strip()
        if not DUE_DAY_PATTERN.fullmatch(text):
            raise ApiError(message)
        value = int(text)
    if not isinstance(value, int) or not 1 <= value <= 31:
        raise ApiError(message)
    return value


def parse_text(value, label: str, *, max_length: int, required: bool = True) -> str:
    if value is None:
        if required:
            raise ApiError(f"{label} is required.")
        return ""
    if not isinstance(value, str):
        raise ApiError(f"{label} must be text.")
    text = value.strip()
    if required and not text:
        raise ApiError(f"{label} is required.")
    if len(text) > max_length:
        raise ApiError(f"{label} must be at most {max_length} characters.")
    return text


def parse_date(value, label: str) -> str:
    if _is_blank(value):
        raise ApiError(f"{label} is required.")
    message = f"{label} must be a real date in YYYY-MM-DD format."
    if not isinstance(value, str):
        raise ApiError(message)
    text = value.strip()
    if not DATE_PATTERN.fullmatch(text):
        raise ApiError(message)
    try:
        datetime.date.fromisoformat(text)
    except ValueError:
        raise ApiError(message) from None
    return text


def parse_identifier(value) -> str | None:
    """A card id supplied by the client. Missing or empty means 'create a new card'."""
    if value is None or value == "":
        return None
    if not isinstance(value, str):
        raise ApiError("Card id must be text.")
    if not ID_PATTERN.fullmatch(value):
        raise ApiError(f"Card id must be 1 to {MAX_ID_LENGTH} letters, digits, '-' or '_'.")
    return value


def parse_card_reference(value, purpose: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ApiError(f"Choose a card for this {purpose}.")
    return value.strip()


def parse_fee_type(value) -> str:
    if value not in FEE_TYPES:
        raise ApiError(f"Fee type must be one of: {', '.join(FEE_TYPES)}.")
    return value


def parse_flag(value, label: str) -> bool:
    if value is _MISSING:
        return True
    if isinstance(value, bool):
        return value
    raise ApiError(f"{label} must be true or false.")


def money(value) -> Decimal:
    """Stored REAL values come back as their shortest decimal form, so arithmetic stays exact."""
    return Decimal(repr(float(value)))


def store(value: Decimal) -> float:
    return float(value.quantize(CENT, rounding=ROUND_HALF_UP))


# ── Database ────────────────────────────────────────────────────────────────────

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


@contextmanager
def get_connection(write: bool = True):
    """One connection per operation. Writes take the lock up front, so two requests cannot both
    read the same balance. The transaction commits on success and rolls back on any error."""
    connection = sqlite3.connect(DB_PATH, timeout=10, isolation_level=None)
    connection.row_factory = sqlite3.Row
    try:
        connection.execute("PRAGMA foreign_keys = ON")
        connection.execute("BEGIN IMMEDIATE" if write else "BEGIN")
        try:
            yield connection
        except BaseException:
            if connection.in_transaction:
                connection.execute("ROLLBACK")
            raise
        if connection.in_transaction:
            connection.execute("COMMIT")
    finally:
        connection.close()


def init_db() -> None:
    with get_connection() as connection:
        for statement in SCHEMA_STATEMENTS:
            connection.execute(statement)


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


def read_state() -> dict:
    with get_connection(write=False) as connection:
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
                "addedOn": row["added_on"],
            }
            for row in connection.execute(
                """
                SELECT id, name, issuer, balance, minimum_payment, due_day, credit_limit, apr,
                       overdue_cleared_through, date(created_at, 'localtime') AS added_on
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
    card_id = parse_identifier(payload.get("id")) or str(uuid.uuid4())
    name = parse_text(payload.get("name"), "Card name", max_length=MAX_NAME_LENGTH)
    issuer = parse_text(payload.get("issuer"), "Issuer", max_length=MAX_NAME_LENGTH)
    balance = balance_field(payload.get("balance"), "Balance")
    minimum_payment = parse_decimal_field(
        payload.get("minimumPayment"), "Minimum payment", low=Decimal("0"), high=MAX_AMOUNT,
        rule=f"zero or greater and no more than ${MAX_AMOUNT:,.0f}",
    )
    due_day = parse_due_day(payload.get("dueDay"))
    credit_limit = parse_optional_decimal_field(
        payload.get("creditLimit"), "Credit limit", low=Decimal("0"), high=MAX_AMOUNT, strict_low=True,
        rule=f"greater than zero and no more than ${MAX_AMOUNT:,.0f}",
    )
    apr = parse_optional_decimal_field(
        payload.get("apr"), "APR", low=Decimal("0"), high=Decimal("100"), rule="between 0 and 100",
    )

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
            (
                card_id,
                name,
                issuer,
                store(balance),
                store(minimum_payment),
                due_day,
                None if credit_limit is None else store(credit_limit),
                None if apr is None else store(apr),
            ),
        )


def clear_overdue(card_id: str) -> None:
    today = datetime.date.today().isoformat()
    with get_connection() as connection:
        cursor = connection.execute(
            "UPDATE cards SET overdue_cleared_through = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
            (today, card_id),
        )
        if cursor.rowcount == 0:
            raise not_found("Card not found.")


def delete_card(card_id: str) -> None:
    with get_connection() as connection:
        cursor = connection.execute("DELETE FROM cards WHERE id = ?", (card_id,))
        if cursor.rowcount == 0:
            raise not_found("Card not found.")


def add_payment(payload: dict) -> None:
    payment_id = str(uuid.uuid4())
    card_id = parse_card_reference(payload.get("cardId"), "payment")
    amount = amount_field(payload.get("amount"))
    payment_date = parse_date(payload.get("date"), "Payment date")
    note = parse_text(payload.get("note"), "Note", max_length=MAX_NOTE_LENGTH, required=False)

    with get_connection() as connection:
        row = connection.execute("SELECT balance FROM cards WHERE id = ?", (card_id,)).fetchone()
        if row is None:
            raise not_found("Card not found.")

        balance = money(row["balance"])
        # Paying more than is owed would be recorded in full while the balance stops at zero,
        # so undoing the payment later would push the balance above where it started.
        if amount > balance:
            raise ApiError(
                f"Payment of ${amount:,.2f} is more than the current balance of ${balance:,.2f}."
            )

        connection.execute(
            """
            INSERT INTO payments (id, card_id, amount, payment_date, note)
            VALUES (?, ?, ?, ?, ?)
            """,
            (payment_id, card_id, store(amount), payment_date, note),
        )
        connection.execute(
            """
            UPDATE cards
            SET balance = ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
            """,
            (store(balance - amount), card_id),
        )


def delete_payment(payment_id: str) -> None:
    with get_connection() as connection:
        payment = connection.execute(
            "SELECT id, card_id, amount FROM payments WHERE id = ?",
            (payment_id,),
        ).fetchone()
        if payment is None:
            raise not_found("Payment not found.")

        card = connection.execute(
            "SELECT balance FROM cards WHERE id = ?",
            (payment["card_id"],),
        ).fetchone()

        if card is not None:
            restored = money(card["balance"]) + money(payment["amount"])
            connection.execute(
                """
                UPDATE cards
                SET balance = ?, updated_at = CURRENT_TIMESTAMP
                WHERE id = ?
                """,
                (store(restored), payment["card_id"]),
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
                INSERT INTO cards (id, name, issuer, balance, minimum_payment, due_day, credit_limit, apr, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now', '-180 days'))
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
    card_id = parse_card_reference(payload.get("cardId"), "fee")
    amount = amount_field(payload.get("amount"))
    fee_date = parse_date(payload.get("date"), "Fee date")
    fee_type = parse_fee_type(payload.get("type"))
    note = parse_text(payload.get("note"), "Note", max_length=MAX_NOTE_LENGTH, required=False)
    adjust_balance = parse_flag(payload.get("adjustBalance", _MISSING), "adjustBalance")

    with get_connection() as connection:
        row = connection.execute("SELECT balance FROM cards WHERE id = ?", (card_id,)).fetchone()
        if row is None:
            raise not_found("Card not found.")

        connection.execute(
            "INSERT INTO fees (id, card_id, amount, fee_date, fee_type, note, balance_adjusted) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (fee_id, card_id, store(amount), fee_date, fee_type, note, int(adjust_balance)),
        )
        if adjust_balance:
            connection.execute(
                "UPDATE cards SET balance = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                (store(money(row["balance"]) + amount), card_id),
            )


def delete_fee(fee_id: str) -> None:
    with get_connection() as connection:
        fee = connection.execute(
            "SELECT id, card_id, amount, balance_adjusted FROM fees WHERE id = ?", (fee_id,)
        ).fetchone()
        if fee is None:
            raise not_found("Fee not found.")

        if fee["balance_adjusted"]:
            card = connection.execute(
                "SELECT balance FROM cards WHERE id = ?", (fee["card_id"],)
            ).fetchone()
            if card is not None:
                restored = max(Decimal("0"), money(card["balance"]) - money(fee["amount"]))
                connection.execute(
                    "UPDATE cards SET balance = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                    (store(restored), fee["card_id"]),
                )

        connection.execute("DELETE FROM fees WHERE id = ?", (fee_id,))


# ── HTTP ────────────────────────────────────────────────────────────────────────

class LedgerHTTPServer(ThreadingHTTPServer):
    def server_bind(self) -> None:
        # HTTPServer.server_bind() asks the resolver for this machine's name, which can take about
        # 30 seconds on some networks before the server prints its address. The name is not used here.
        socketserver.TCPServer.server_bind(self)
        host, port = self.server_address[:2]
        self.server_name = str(host)
        self.server_port = port


def _reject_json_constant(name: str):
    # Python accepts NaN and Infinity by default, which are not valid JSON and would become NULL in SQLite.
    raise ValueError(f"Invalid constant {name}")


class FinanceHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(BASE_DIR), **kwargs)

    def do_GET(self) -> None:
        path = urlparse(self.path).path
        if path == "/api/state":
            self.run_api(lambda: self.send_json(read_state()))
            return
        if path.startswith("/api/"):
            self.send_json({"error": "Route not found."}, status=HTTPStatus.NOT_FOUND)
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
        self.run_api(lambda: self.route_post(path))

    def do_DELETE(self) -> None:
        path = urlparse(self.path).path
        self.run_api(lambda: self.route_delete(path))

    def route_post(self, path: str) -> None:
        if path == "/api/cards":
            upsert_card(self.read_json_body())
        elif path == "/api/payments":
            add_payment(self.read_json_body())
        elif path == "/api/fees":
            add_fee(self.read_json_body())
        elif path == "/api/demo":
            load_demo_data()
        elif path.startswith("/api/cards/") and path.endswith("/clear-overdue"):
            card_id = unquote(path.removeprefix("/api/cards/").removesuffix("/clear-overdue"))
            clear_overdue(card_id)
        else:
            raise not_found("Route not found.")
        self.send_json(read_state())

    def route_delete(self, path: str) -> None:
        if path.startswith("/api/cards/"):
            delete_card(unquote(path.removeprefix("/api/cards/")))
        elif path.startswith("/api/payments/"):
            delete_payment(unquote(path.removeprefix("/api/payments/")))
        elif path.startswith("/api/fees/"):
            delete_fee(unquote(path.removeprefix("/api/fees/")))
        else:
            raise not_found("Route not found.")
        self.send_json(read_state())

    def run_api(self, action) -> None:
        """Turn every failure into JSON. Client mistakes get their message; anything else is logged
        and reported as a generic 500, so the browser never sees a dropped connection."""
        try:
            action()
        except ApiError as error:
            self.send_json({"error": str(error)}, status=error.status)
        except Exception:  # noqa: BLE001 - last line of defence for the API
            traceback.print_exc()
            self.send_json(
                {"error": "Something went wrong on the server. Check the terminal for details."},
                status=HTTPStatus.INTERNAL_SERVER_ERROR,
            )

    def read_json_body(self) -> dict:
        header = self.headers.get("Content-Length")
        try:
            length = 0 if header is None or not header.strip() else int(header)
        except ValueError:
            raise ApiError("Content-Length must be a whole number.") from None
        if length < 0:
            raise ApiError("Content-Length must be a whole number.")
        if length > MAX_BODY_BYTES:
            # Read and discard the body first, so the client sees the 413 instead of a reset connection.
            remaining = length
            while remaining > 0:
                chunk = self.rfile.read(min(remaining, 65536))
                if not chunk:
                    break
                remaining -= len(chunk)
            raise ApiError("Request body is too large.", HTTPStatus.REQUEST_ENTITY_TOO_LARGE)

        raw_body = self.rfile.read(length) if length else b""
        if not raw_body.strip():
            return {}
        try:
            payload = json.loads(raw_body.decode("utf-8"), parse_constant=_reject_json_constant)
        except (UnicodeDecodeError, ValueError):
            raise ApiError("Invalid JSON payload.") from None
        if not isinstance(payload, dict):
            raise ApiError("Request body must be a JSON object.")
        return payload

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
    if not 0 <= args.port <= 65535:
        sys.exit("--port must be between 0 and 65535.")
    if args.db:
        DB_PATH = Path(args.db).expanduser().resolve()

    try:
        init_db()
        migrate_db()
        if args.demo:
            load_demo_data()
    except sqlite3.Error as error:
        sys.exit(f"Could not open the database at {DB_PATH}: {error}")

    if args.demo:
        print("Loaded demo data (existing cards, payments and fees were replaced).")

    server = LedgerHTTPServer((args.host, args.port), FinanceHandler)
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
