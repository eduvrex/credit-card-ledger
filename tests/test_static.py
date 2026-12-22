"""Only the front-end files are served. The database, the server code and anything else are not."""

from __future__ import annotations

import unittest

from tests.support import ServerTestCase
import server


class StaticAllowlistTests(ServerTestCase):
    def test_front_end_files_are_served(self):
        for path, marker in [
            ("/", "<!DOCTYPE html>"),
            ("/index.html", "<!DOCTYPE html>"),
            ("/app.js", "function boot"),
            ("/styles.css", "{"),
        ]:
            with self.subTest(path=path):
                status, body = self.call("GET", path)
                self.assertEqual(status, 200)
                self.assertIn(marker, body)

    def test_query_string_on_an_allowed_file_is_ignored(self):
        status, _ = self.call("GET", "/app.js?v=2")
        self.assertEqual(status, 200)

    def test_database_file_is_never_served(self):
        # The database is in a temp folder here, but the request must fail whatever its name.
        for path in [f"/{self.db_path.name}", "/ledger.sqlite3", "/demo.sqlite3", "/ledger.db"]:
            with self.subTest(path=path):
                status, _ = self.call("GET", path)
                self.assertEqual(status, 404)

    def test_python_and_project_files_are_not_served(self):
        for path in ["/server.py", "/tests/test_api.py", "/README.md", "/.gitignore", "/.git/config",
                     "/docs/screenshot.png", "/.github/workflows/ci.yml"]:
            with self.subTest(path=path):
                status, _ = self.call("GET", path)
                self.assertEqual(status, 404)

    def test_parent_directory_traversal_is_rejected(self):
        for path in ["/../server.py", "/..%2fserver.py", "/%2e%2e/server.py", "/static/../../server.py",
                     "/..\\server.py"]:
            with self.subTest(path=path):
                status, _ = self.call("GET", path)
                self.assertEqual(status, 404)

    def test_near_miss_names_are_not_served(self):
        for path in ["/app.js/", "/index.html/", "/APP.JS", "/app.js.bak", "/%69ndex.html"]:
            with self.subTest(path=path):
                status, _ = self.call("GET", path)
                self.assertEqual(status, 404)

    def test_head_follows_the_same_allowlist(self):
        status, _ = self.call("HEAD", "/server.py")
        self.assertEqual(status, 404)
        status, _ = self.call("HEAD", "/app.js")
        self.assertEqual(status, 200)

    def test_allowlist_constant_is_exactly_the_front_end_files(self):
        self.assertEqual(server.STATIC_FILES, {"/", "/index.html", "/app.js", "/styles.css"})


if __name__ == "__main__":
    unittest.main()
