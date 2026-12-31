import contextlib
import io
import os
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(__file__))
import pr_tested as pt


def job(name, conclusion="success"):
    return {"name": name, "conclusion": conclusion}


def api(runs, jobs=()):
    """runs: (id, repo id, event, workflow file)."""
    def get(path):
        if path.startswith("actions/artifacts?"):
            return {"artifacts": [{"workflow_run": {"id": r[0], "head_repository_id": r[1]}} for r in runs]}
        if "/jobs?" in path:
            page = int(path.rsplit("page=", 1)[1])
            return {"total_count": len(jobs), "jobs": list(jobs)[(page - 1) * 100 : page * 100]}
        r = next(r for r in runs if r[0] == int(path.rsplit("/", 1)[1]))
        return {"event": r[2], "path": f".github/workflows/{r[3]}"}
    return get


class Passed(unittest.TestCase):
    def test_only_successes_count(self):
        jobs = [job("server"), job("app", "failure"), job("opus", "skipped"),
                job("admin", "cancelled"), job("helm", None)]
        self.assertEqual(pt.passed(jobs), ["server"])

    def test_a_matrix_needs_every_leg(self):
        self.assertEqual(pt.passed([job("b (1.5)"), job("b (1.6)")]), ["b"])
        self.assertEqual(pt.passed([job("b (1.5)"), job("b (1.6)", "failure")]), [])

    def test_every_page_is_read(self):
        jobs = [job(f"j{i}") for i in range(100)] + [job("last")]
        self.assertEqual(len(pt.all_jobs(api([], jobs), 1)), 101)


class FindRun(unittest.TestCase):
    def find(self, *runs):
        return pt.find_run(api(runs), 7, "ci.yml", "x")

    def test_what_counts(self):
        self.assertEqual(self.find((1, 7, "pull_request", "ci.yml")), 1)

    def test_what_does_not(self):
        self.assertIsNone(self.find())
        self.assertIsNone(self.find((1, 8, "pull_request", "ci.yml")), "a fork")
        self.assertIsNone(self.find((1, 7, "push", "ci.yml")), "not a pull request")
        self.assertIsNone(self.find((1, 7, "pull_request", "ios.yml")), "another workflow")

    def test_the_newest_decides(self):
        self.assertEqual(self.find((1, 7, "pull_request", "ci.yml"), (3, 7, "pull_request", "ci.yml")), 3)


class Main(unittest.TestCase):
    def run_main(self, get):
        with tempfile.NamedTemporaryFile("r") as out:
            env = {"GITHUB_REPOSITORY": "o/r", "GITHUB_REPOSITORY_ID": "7", "GH_TOKEN": "t", "GITHUB_OUTPUT": out.name}
            with mock.patch.dict(os.environ, env), mock.patch.object(pt, "github", lambda *a: get), \
                    mock.patch.object(pt, "tree_artifact", lambda: "x"), \
                    contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(pt.main(["jobs", "ci.yml"]), 0)
            return out.read()

    def test_found(self):
        get = api([(5, 7, "pull_request", "ci.yml")], [job("server")])
        self.assertEqual(self.run_main(get), 'run=5\njobs=["server"]\n')

    def test_an_api_error_runs_everything(self):
        def down(path):
            raise TimeoutError
        self.assertEqual(self.run_main(down), "run=\njobs=[]\n")


if __name__ == "__main__":
    unittest.main()
