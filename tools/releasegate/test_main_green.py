"""Tests for main_green.py: python3 -m unittest discover -s tools/releasegate"""

import unittest
import urllib.error

import main_green as mg

REL = "chore: release main (#1)"


def job(name, conclusion="success", on="ioio-k8s"):
    """A job; conclusion None is one that hasn't finished."""
    status = "completed" if conclusion else "queued"
    return {"name": name, "status": status, "conclusion": conclusion, "labels": [on], "html_url": f"job/{name}"}


class Repo:
    """A fake API: commits newest first, and runs per workflow."""

    def __init__(self, *commits):
        self.commits = [{"sha": s, "commit": {"message": m}} for s, m in commits]
        self.runs = {wf: [] for wf in mg.WORKFLOWS}
        self.jobs = {}
        self.calls = []
        self.artifacts = {}

    def run(self, wf, sha, jobs=(), status="completed", conclusion="success"):
        rid = len(self.jobs) + 1
        self.jobs[rid] = list(jobs)
        self.runs[wf].append({
            "id": rid, "run_attempt": 1, "name": wf, "head_sha": sha, "status": status,
            "conclusion": conclusion if status == "completed" else None, "html_url": f"run/{rid}",
        })
        return self

    def get(self, path):
        self.calls.append(path)
        if path.startswith("commits?"):
            return self.commits
        if path.startswith("actions/workflows/"):
            return {"workflow_runs": self.runs[path.split("/")[2]]}
        rid = int(path.split("/")[2])
        if "/artifacts?" in path:
            return {"artifacts": [{"name": n} for n in self.artifacts.get(rid, [])]}
        page = int(path.rsplit("page=", 1)[1])
        jobs = self.jobs[rid]
        return {"total_count": len(jobs), "jobs": jobs[(page - 1) * 100 : page * 100]}

    def state(self):
        return mg.Main(self.get).state()


class State(unittest.TestCase):
    def assertGreen(self, repo):
        self.assertEqual(repo.state()[1:], ([], []))

    def assertFailed(self, repo, text):
        _, waiting, failed = repo.state()
        self.assertEqual(waiting, [])
        self.assertEqual(len(failed), 1, failed)
        self.assertIn(text, failed[0])

    def test_green(self):
        self.assertGreen(Repo(("b", "fix: x"), ("a", REL)).run("ci.yml", "b", [job("server")]))

    def test_a_failure_hidden_by_a_later_skip_still_counts(self):
        r = Repo(("c", "docs: x"), ("b", "fix: x"), ("a", REL))
        r.run("ci.yml", "c", [job("changes"), job("server", "skipped")])
        r.run("ci.yml", "b", [job("changes"), job("server", "failure")], conclusion="failure")
        self.assertFailed(r, "server: failure")

    def test_a_later_success_clears_a_failure(self):
        r = Repo(("c", "fix: y"), ("b", "fix: x"), ("a", REL))
        r.run("ci.yml", "c", [job("server")])
        r.run("ci.yml", "b", [job("server", "failure")], conclusion="failure")
        self.assertGreen(r)

    def test_order_is_the_commits_not_the_apis(self):
        r = Repo(("c", "fix: y"), ("b", "fix: x"), ("a", REL))
        r.run("ci.yml", "b", [job("server")])
        r.run("ci.yml", "c", [job("server", "failure")], conclusion="failure")
        self.assertFailed(r, "server: failure")

    def test_the_last_releases_own_push_counts_and_nothing_older(self):
        r = Repo(("b", "docs: x"), ("a", REL), ("z", "fix: old"))
        r.run("ci.yml", "b", [job("changes")])
        r.run("rust-core.yml", "z", [job("xcode", "failure")], conclusion="failure")
        self.assertGreen(r)
        r.run("rust-core.yml", "a", [job("rust", "failure")], conclusion="failure")
        self.assertFailed(r, "rust: failure")

    def test_an_unfinished_run_waits_even_over_an_older_failure(self):
        r = Repo(("b", "fix: x"), ("a", REL)).run("ci.yml", "b", [job("changes")])
        r.run("rust-core.yml", "b", status="queued")
        r.run("rust-core.yml", "a", [job("xcode", "failure")], conclusion="failure")
        _, waiting, failed = r.state()
        self.assertEqual((len(waiting), failed), (1, []))

    def test_macos_jobs_are_not_judged(self):
        r = Repo(("a", REL)).run("ci.yml", "a", [
            job("server"),
            job("relay-macos", "cancelled", on="macos-latest"),
            job("relay-darwin", "failure", on="macos-latest"),
        ], conclusion="failure")
        self.assertGreen(r)

    def test_a_run_with_only_macos_jobs_left_is_judged_now(self):
        r = Repo(("a", REL)).run("ci.yml", "a", [job("server"), job("mac", None, on="macos-latest")], status="in_progress")
        self.assertGreen(r)
        r = Repo(("a", REL)).run("ci.yml", "a", [job("server", "failure"), job("mac", None, on="xcode-27")], status="in_progress")
        self.assertFailed(r, "server: failure")

    def test_a_run_with_another_job_left_waits(self):
        r = Repo(("a", REL)).run("ci.yml", "a", [job("server", None), job("mac", None, on="macos-latest")], status="in_progress")
        self.assertEqual(len(r.state()[1]), 1)

    def test_a_run_between_jobs_waits(self):
        r = Repo(("a", REL)).run("ci.yml", "a", [job("changes")], status="in_progress")
        self.assertEqual(len(r.state()[1]), 1)

    def test_ci_not_started_on_the_tip_waits(self):
        r = Repo(("b", "fix: x"), ("a", REL)).run("ci.yml", "a", [job("changes")])
        self.assertIn("not started", r.state()[1][0])

    def test_a_run_cancelled_before_its_first_job_is_not_green_whatever_followed(self):
        r = Repo(("b", "docs: x"), ("a", REL))
        r.run("ci.yml", "b", [job("changes"), job("server", "skipped")])
        r.run("ci.yml", "a", [], conclusion="cancelled")
        self.assertFailed(r, "without running a job")

    def test_a_failed_changes_job_is_not_answered_by_a_newer_one(self):
        r = Repo(("b", "docs: x"), ("a", REL))
        r.run("ci.yml", "b", [job("changes"), job("server", "skipped")])
        r.run("ci.yml", "a", [job("changes", "failure"), job("server", "skipped")], conclusion="failure")
        self.assertFailed(r, "changes: failure")

    def finish(self, before, after, conclusion):
        """One Main looks while the run is going, then again once it is done."""
        r = Repo(("a", REL)).run("ci.yml", "a", before, status="in_progress")
        main = mg.Main(r.get)
        self.assertEqual(len(main.state()[1]), 1)
        r.jobs[1] = after
        r.runs["ci.yml"][0].update(status="completed", conclusion=conclusion)
        return main.state()[1:]

    def test_a_job_that_passes_between_looks_is_green(self):
        self.assertEqual(self.finish([job("server", None)], [job("server")], "success"), ([], []))

    def test_a_job_listed_and_failed_between_looks_is_seen(self):
        _, failed = self.finish([job("linux")], [job("linux"), job("deb", "failure")], "failure")
        self.assertEqual(len(failed), 1)

    def test_a_cancelled_run_with_nothing_newer_is_not_green(self):
        r = Repo(("b", "fix: x"), ("a", REL)).run("ci.yml", "b", [job("changes")])
        r.run("rust-core.yml", "a", [], conclusion="cancelled")
        self.assertFailed(r, "without running a job")

    def test_a_workflow_that_did_not_load_is_not_green(self):
        r = Repo(("b", "fix: x"), ("a", REL)).run("ci.yml", "b", [job("changes")])
        r.run("broadcast-desktop.yml", "b", [], conclusion="failure")
        self.assertFailed(r, "without running a job")

    def test_a_job_cancelled_midway_is_not_green(self):
        r = Repo(("a", REL)).run("ci.yml", "a", [job("server", "cancelled")], conclusion="cancelled")
        self.assertFailed(r, "server: cancelled")

    def test_a_cancelled_badge_publish_is_not_a_verdict(self):
        r = Repo(("a", REL))
        r.run("ci.yml", "a", [job("server"), job("coverage-badges", "cancelled")], conclusion="cancelled")
        self.assertGreen(r)

    def test_an_unexpanded_cancelled_matrix_is_answered_by_newer_legs(self):
        r = Repo(("b", "fix: x"), ("a", REL)).run("ci.yml", "b", [job("changes")])
        r.run("broadcast-desktop.yml", "b", [job("linux-deb (a)"), job("linux-deb (b)")])
        r.run("broadcast-desktop.yml", "a", [job("linux-deb", "cancelled")], conclusion="cancelled")
        self.assertGreen(r)

    def test_matrix_legs_are_judged_one_by_one(self):
        r = Repo(("b", "fix: x"), ("a", REL))
        r.run("ci.yml", "b", [job("docker (app)")])
        r.run("ci.yml", "a", [job("docker (relay)", "failure")], conclusion="failure")
        self.assertFailed(r, "docker (relay)")

    def pr_passed(self, *pr_jobs, proof=True, newest=()):
        """b broke `server` and `bridge`; c skipped both, its PR ran pr_jobs."""
        r = Repo(("d", "docs: y"), ("c", "fix: y"), ("b", "fix: x"), ("a", REL))
        r.run("ci.yml", "b", [job("server", "failure"), job("bridge (1.5)", "failure")], conclusion="failure")
        r.run("ci.yml", "c", [job("changes"), job("server", "skipped"), job("bridge", "skipped")])
        r.run("ci.yml", "d", [job("changes"), *newest])
        r.jobs[99] = list(pr_jobs)
        if proof:
            r.artifacts[2] = ["tested-tree-x", "passed-in-pr-run-99"]
        return r

    def test_a_pass_in_the_pr_clears_an_older_failure(self):
        self.assertGreen(self.pr_passed(job("server"), job("bridge (1.5)"), job("bridge (1.6)")))

    def test_a_pr_that_did_not_pass_the_job_clears_nothing(self):
        self.assertFailed(self.pr_passed(job("server"), job("bridge (1.5)"), job("bridge (1.6)", "failure")), "bridge")
        self.assertFailed(self.pr_passed(job("server", "skipped"), job("bridge (1.5)")), "server")

    def test_a_skip_without_the_prs_run_clears_nothing(self):
        self.assertEqual(len(self.pr_passed(job("server"), job("bridge (1.5)"), proof=False).state()[2]), 2)

    def test_a_failure_newer_than_the_prs_pass_counts(self):
        self.assertFailed(self.pr_passed(job("server"), job("bridge (1.5)"), newest=[job("server", "failure")]), "server")

    def test_every_page_of_jobs_is_read(self):
        jobs = [job(f"j{i}") for i in range(100)] + [job("last", "failure")]
        self.assertFailed(Repo(("a", REL)).run("ci.yml", "a", jobs, conclusion="failure"), "last")


class Wait(unittest.TestCase):
    def wait(self, states, **kw):
        clock = [0.0]
        lines = []

        class Fake:
            def state(self):
                s = states.pop(0) if len(states) > 1 else states[0]
                if isinstance(s, Exception):
                    raise s
                return s

        def sleep(s):
            clock[0] += s

        kw = {"timeout": 1000, "interval": 100, "settle": 10, **kw}
        rc = mg.wait_for_green(Fake(), sleep=sleep, now=lambda: clock[0], out=lines.append, **kw)
        return rc, clock[0], lines

    def test_green_is_seen_twice(self):
        self.assertEqual(self.wait([("a", [], [])])[:2], (0, 10))

    def test_a_run_appearing_after_the_first_look_is_waited_for(self):
        rc, _, lines = self.wait([("a", [], []), ("a", ["ios"], []), ("a", [], ["ios / xcode"])])
        self.assertEqual(rc, 1)
        self.assertIn("  ios / xcode", lines)

    def test_a_new_tip_starts_over(self):
        self.assertEqual(self.wait([("a", [], []), ("b", [], []), ("b", [], [])])[:2], (0, 20))

    def test_gives_up(self):
        self.assertEqual(self.wait([("a", ["ios"], [])])[:2], (1, 1000))

    def test_a_failure_also_names_what_was_not_judged(self):
        rc, _, lines = self.wait([("a", ["ios in_progress"], ["CI / server"])])
        self.assertEqual(rc, 1)
        self.assertIn("  (unfinished, so not judged) ios in_progress", lines)

    def test_an_api_error_is_retried(self):
        self.assertEqual(self.wait([urllib.error.URLError("x"), ("a", [], [])])[0], 0)


if __name__ == "__main__":
    unittest.main()
