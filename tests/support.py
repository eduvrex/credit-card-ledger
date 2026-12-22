"""Shared helpers for the test suite.

Every test gets its own temporary SQLite file, so nothing touches a real ledger.
Tests that need HTTP start the real request handler on a free port on 127.0.0.1.
"""

from __future__ import annotations

import contextlib
import http.client
import json
import sqlite3
import sys
import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import server  # noqa: E402  (import after sys.path setup)


def query(sql: str, params: tuple = ()) -> list[sqlite3.Row]:
    """Run a read-only query against the test database and close the connection."""
    with contextlib.closing(sqlite3.connect(server.DB_PATH)) as connection:
        connection.row_factory = sqlite3.Row
        return connection.execute(sql, params).fetchall()


class DatabaseTestCase(unittest.TestCase):
    """Creates a fresh, migrated database in a temp folder for each test."""

    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.db_path = Path(self._tmp.name) / "ledger-test.sqlite3"
        self._saved_db_path = server.DB_PATH
        server.DB_PATH = self.db_path
        server.init_db()
        server.migrate_db()

    def tearDown(self) -> None:
        server.DB_PATH = self._saved_db_path
        self._tmp.cleanup()

    def make_card(self, **overrides) -> dict:
        payload = {
            "name": "Test Visa",
            "issuer": "Test Bank",
            "balance": 1000,
            "minimumPayment": 40,
            "dueDay": 18,
            "creditLimit": 5000,
            "apr": 24,
        }
        payload.update(overrides)
        server.upsert_card(payload)
        return self.card_by_name(payload["name"])

    def card_by_name(self, name: str) -> dict:
        cards = [card for card in server.read_state()["cards"] if card["name"] == name]
        self.assertEqual(len(cards), 1, f"expected one card named {name!r}")
        return cards[0]

    def balance_of(self, card_id: str) -> float:
        return next(card["balance"] for card in server.read_state()["cards"] if card["id"] == card_id)


class ServerTestCase(DatabaseTestCase):
    """Adds a real HTTP server on a free port, bound to 127.0.0.1."""

    def setUp(self) -> None:
        super().setUp()
        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.FinanceHandler)
        self.port = self.httpd.server_address[1]
        self.thread = threading.Thread(target=self.httpd.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
        self.thread.start()

    def tearDown(self) -> None:
        self.httpd.shutdown()
        self.httpd.server_close()
        self.thread.join(timeout=5)
        super().tearDown()

    def call(self, method: str, path: str, body=None, *, raw: bytes | None = None, headers: dict | None = None):
        """Send one request. Returns (status, decoded JSON for API responses or text otherwise)."""
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            request_headers = dict(headers or {})
            data = raw
            if body is not None:
                data = json.dumps(body).encode("utf-8")
                request_headers.setdefault("Content-Type", "application/json")
            connection.request(method, path, body=data, headers=request_headers)
            response = connection.getresponse()
            text = response.read().decode("utf-8", errors="replace")
            content_type = response.getheader("Content-Type", "")
            if content_type.startswith("application/json") and text:
                return response.status, json.loads(text)
            return response.status, text
        finally:
            connection.close()

    def post_card(self, **overrides) -> dict:
        payload = {
            "name": "Test Visa",
            "issuer": "Test Bank",
            "balance": 1000,
            "minimumPayment": 40,
            "dueDay": 18,
            "creditLimit": 5000,
            "apr": 24,
        }
        payload.update(overrides)
        status, state = self.call("POST", "/api/cards", payload)
        self.assertEqual(status, 200, state)
        return next(card for card in state["cards"] if card["name"] == payload["name"])
