"""Schema creation, migrations and how payments and fees move card balances."""

from __future__ import annotations

import contextlib
import datetime
import sqlite3
import unittest
from pathlib import Path
import tempfile

from tests.support import DatabaseTestCase, query
import server


class SchemaTests(DatabaseTestCase):
    def test_fresh_database_has_all_tables_and_columns(self):
        tables = {row["name"] for row in query("SELECT name FROM sqlite_master WHERE type = 'table'")}
        self.assertTrue({"cards", "payments", "fees"} <= tables)

        card_columns = {row["name"] for row in query("PRAGMA table_info(cards)")}
        self.assertTrue(
            {"id", "name", "issuer", "balance", "minimum_payment", "due_day", "credit_limit", "apr",
             "overdue_cleared_through"} <= card_columns
        )
        fee_columns = {row["name"] for row in query("PRAGMA table_info(fees)")}
        self.assertIn("balance_adjusted", fee_columns)

    def test_schema_setup_is_idempotent_and_keeps_data(self):
        self.make_card(name="Kept Card")
        server.init_db()
        server.migrate_db()
        self.assertEqual([card["name"] for card in server.read_state()["cards"]], ["Kept Card"])

    def test_check_constraints_reject_bad_due_day_and_zero_amounts(self):
        with contextlib.closing(sqlite3.connect(server.DB_PATH)) as connection:
            connection.execute("PRAGMA foreign_keys = ON")
            with self.assertRaises(sqlite3.IntegrityError):
                connection.execute(
                    "INSERT INTO cards (id, name, issuer, balance, minimum_payment, due_day) "
                    "VALUES ('x', 'a', 'b', 0, 0, 0)"
                )
            connection.execute(
                "INSERT INTO cards (id, name, issuer, balance, minimum_payment, due_day) "
                "VALUES ('c', 'a', 'b', 0, 0, 10)"
            )
            with self.assertRaises(sqlite3.IntegrityError):
                connection.execute(
                    "INSERT INTO payments (id, card_id, amount, payment_date) VALUES ('p', 'c', 0, '2026-01-01')"
                )

    def test_deleting_a_card_cascades_to_payments_and_fees(self):
        card = self.make_card()
        server.add_payment({"cardId": card["id"], "amount": 50, "date": "2026-01-05"})
        server.add_fee({"cardId": card["id"], "amount": 25, "date": "2026-01-06", "type": "late_fee"})

        server.delete_card(card["id"])

        self.assertEqual(query("SELECT COUNT(*) AS n FROM payments")[0]["n"], 0)
        self.assertEqual(query("SELECT COUNT(*) AS n FROM fees")[0]["n"], 0)

    def test_migration_upgrades_an_old_database_without_losing_rows(self):
        old_path = Path(tempfile.mkdtemp()) / "old.sqlite3"
        with contextlib.closing(sqlite3.connect(old_path)) as connection:
            connection.executescript(
                """
                CREATE TABLE cards (
                    id TEXT PRIMARY KEY, name TEXT NOT NULL, issuer TEXT NOT NULL,
                    balance REAL NOT NULL, minimum_payment REAL NOT NULL,
                    due_day INTEGER NOT NULL, credit_limit REAL, apr REAL,
                    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                );
                CREATE TABLE payments (
                    id TEXT PRIMARY KEY, card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
                    amount REAL NOT NULL, payment_date TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                );
                CREATE TABLE fees (
                    id TEXT PRIMARY KEY, card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
                    amount REAL NOT NULL, fee_date TEXT NOT NULL, fee_type TEXT NOT NULL DEFAULT 'late_fee',
                    note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                );
                INSERT INTO cards (id, name, issuer, balance, minimum_payment, due_day)
                    VALUES ('old-card', 'Old', 'Bank', 100, 10, 5);
                INSERT INTO fees (id, card_id, amount, fee_date) VALUES ('old-fee', 'old-card', 15, '2025-01-05');
                """
            )
            connection.commit()

        saved = server.DB_PATH
        server.DB_PATH = old_path
        try:
            server.migrate_db()
            state = server.read_state()
        finally:
            server.DB_PATH = saved
            old_path.unlink()
            old_path.parent.rmdir()

        self.assertEqual(state["cards"][0]["name"], "Old")
        self.assertIsNone(state["cards"][0]["overdueClearedThrough"])
        self.assertEqual(state["fees"][0]["id"], "old-fee")
        self.assertTrue(state["fees"][0]["balanceAdjusted"])


class LedgerMathTests(DatabaseTestCase):
    def test_payment_lowers_balance_and_is_listed(self):
        card = self.make_card(balance=1000)
        server.add_payment({"cardId": card["id"], "amount": 250, "date": "2026-02-01", "note": "Extra"})

        self.assertEqual(self.balance_of(card["id"]), 750)
        payments = server.read_state()["payments"]
        self.assertEqual(len(payments), 1)
        self.assertEqual(payments[0]["note"], "Extra")

    def test_undoing_a_payment_restores_the_balance(self):
        card = self.make_card(balance=1000)
        server.add_payment({"cardId": card["id"], "amount": 250, "date": "2026-02-01"})
        payment_id = server.read_state()["payments"][0]["id"]

        server.delete_payment(payment_id)

        self.assertEqual(self.balance_of(card["id"]), 1000)
        self.assertEqual(server.read_state()["payments"], [])

    def test_fee_added_to_balance_increases_it(self):
        card = self.make_card(balance=500)
        server.add_fee({"cardId": card["id"], "amount": 39, "date": "2026-03-02", "type": "late_fee",
                        "adjustBalance": True})
        self.assertEqual(self.balance_of(card["id"]), 539)

    def test_fee_recorded_only_leaves_balance_unchanged(self):
        card = self.make_card(balance=500)
        server.add_fee({"cardId": card["id"], "amount": 39, "date": "2026-03-02", "type": "interest",
                        "adjustBalance": False})

        self.assertEqual(self.balance_of(card["id"]), 500)
        fee = server.read_state()["fees"][0]
        self.assertFalse(fee["balanceAdjusted"])

    def test_deleting_an_adjusting_fee_reverses_the_balance_change(self):
        card = self.make_card(balance=500)
        server.add_fee({"cardId": card["id"], "amount": 39, "date": "2026-03-02", "type": "late_fee"})
        fee_id = server.read_state()["fees"][0]["id"]

        server.delete_fee(fee_id)

        self.assertEqual(self.balance_of(card["id"]), 500)

    def test_deleting_a_fee_that_did_not_change_the_balance_leaves_it_alone(self):
        card = self.make_card(balance=500)
        server.add_fee({"cardId": card["id"], "amount": 39, "date": "2026-03-02", "type": "interest",
                        "adjustBalance": False})
        fee_id = server.read_state()["fees"][0]["id"]

        server.delete_fee(fee_id)

        self.assertEqual(self.balance_of(card["id"]), 500)

    def test_clear_overdue_stores_today(self):
        import datetime

        card = self.make_card()
        server.clear_overdue(card["id"])
        stored = server.read_state()["cards"][0]["overdueClearedThrough"]
        self.assertEqual(stored, datetime.date.today().isoformat())

    def test_demo_data_replaces_everything_in_the_database(self):
        self.make_card(name="Before demo")
        server.load_demo_data()
        names = sorted(card["name"] for card in server.read_state()["cards"])
        self.assertEqual(names, ["Demo Mastercard", "Demo Store Card", "Demo Visa"])
        self.assertTrue(server.read_state()["fees"])
        half_a_year_ago = (datetime.date.today() - datetime.timedelta(days=150)).isoformat()
        self.assertTrue(all(card["addedOn"] < half_a_year_ago for card in server.read_state()["cards"]),
                        "demo cards look like they were added before their payments")


if __name__ == "__main__":
    unittest.main()
