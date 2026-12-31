#!/usr/bin/env python3
"""Is `main` green? The check a release PR waits for (release-gate.yml).

The release PR does not re-run the suites a push to main has already run on
the same code, and a release's images are published without waiting for CI.
So the release PR may merge only when main's own runs are green, and this
says whether they are.

"The newest run passed" is not the question. Jobs are path-filtered: a docs
push after a commit that broke the relay is a green CI run with `server`
skipped. The question is asked per JOB: over the pushes since the last
release (that release's own push included), did each job's newest run that
wasn't skipped succeed?

  * macOS jobs are not asked: neither waited for nor judged. GitHub's macOS
    runners are scarce enough that it cancels jobs it never started (eight in
    one afternoon, 2026-12-30), and a release must not hang on that. All of
    ios.yml runs there, so it is not in WORKFLOWS. Look at those jobs
    yourself before a release that touches Apple code.
  * A run that hasn't finished: wait for it, unless only macOS jobs are left.
    It may re-decide any job.
  * A run that ended without a job tested nothing: a workflow that did not
    load, or one cancelled before it started. Not green, and no newer run
    stands in for it, since that one skipped what its own push didn't touch.
    Every workflow here gives each push to main its own concurrency group, so
    GitHub cancels none by itself.
  * A failed `changes` job skips every suite behind it. A newer push diffs
    only its own commits, so its `changes` doesn't answer for that either:
    only re-running the failed one does.
  * A push whose exact files its own PR tested skips the jobs that passed
    there (pr_tested.py) and leaves an artifact naming the PR's run. Those
    passes count as this push's own, so they clear an older failure.
  * Jobs that need a macOS job (relay-release, attach-release) are not listed
    until it ends, so they aren't waited for. They publish files and test
    nothing.

To clear a failure: push a fix, or re-run the failed job on main if it was a
flake. release-gate.yml then re-runs this check. Three failures outlive a
fix, because the push that fixes them doesn't run them again: `changes`, a
run without jobs, and Android's `release` job, which runs only when the
version moves. Only a re-run clears those, and a re-run uses the old commit.
If it can't pass, check the rest of main by hand and label the release PR
`release-without-green-main`.

Standard library only, like the other tools CI calls.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.request
from typing import Callable

import pr_tested

# The workflows that test a push to main.
WORKFLOWS = ("ci.yml", "android.yml", "broadcast-desktop.yml", "rust-core.yml")
# Not path-filtered, so a main commit without a run of it is one GitHub has
# not started yet.
EVERY_PUSH = "ci.yml"
# Publishes a number and tests nothing, and three workflows share its
# concurrency group, so a busy main cancels it routinely.
NOT_A_TEST = {"coverage-badges"}
# Decides which jobs its run skips (ci.yml, android.yml).
PATH_FILTER = "changes"
RELEASE_SUBJECT = "chore: release main"

Get = Callable[[str], object]


def commits_since_release(commits: list[dict]) -> list[str]:
    """SHAs, newest first, down to and including the last release commit."""
    shas = []
    for c in commits:
        shas.append(c["sha"])
        if c["commit"]["message"].startswith(RELEASE_SUBJECT):
            break
    return shas


def on_mac(job: dict) -> bool:
    return any(label.startswith(("macos", "xcode")) for label in job["labels"])


def unfinished(run: dict, jobs_of: Callable[[dict], list[dict]]) -> bool:
    """Is there anything left in this run to wait for?"""
    if run["status"] == "completed":
        return False
    left = [j for j in jobs_of(run) if j["status"] != "completed"]
    # None left in a run that goes on: the next jobs are about to appear.
    return not left or not all(on_mac(j) for j in left)


def judge(
    runs: list[dict],
    jobs_of: Callable[[dict], list[dict]],
    passed_in_pr: Callable[[dict], list[str]] = lambda run: [],
) -> tuple[list[str], list[str]]:
    """(waiting, failed) for one workflow's runs, newest first."""
    waiting = [f"{r['name']} {r['status']}: {r['html_url']}" for r in runs if unfinished(r, jobs_of)]
    if waiting:
        return waiting, []
    failed: list[str] = []
    decided: set[str] = set()
    # Jobs whose newest verdict is their PR's, whole matrices included: a
    # skipped matrix is listed under its bare name.
    by_pr: set[str] = set()
    for run in runs:
        jobs = jobs_of(run)
        if not jobs:
            failed.append(f"{run['name']} ended as {run['conclusion']} without running a job: {run['html_url']}")
            continue
        proven = set(passed_in_pr(run)) if any(j["conclusion"] == "skipped" for j in jobs) else set()
        newly_by_pr: set[str] = set()
        for job in jobs:
            if on_mac(job):
                continue
            name, verdict = job["name"], job["conclusion"]
            if verdict == "skipped" and name in proven:
                newly_by_pr.add(name)
            if verdict == "skipped" or name in NOT_A_TEST:
                continue
            if pr_tested.base_name(name) in by_pr and name != PATH_FILTER:
                continue
            if name in decided and name != PATH_FILTER:
                continue
            # A matrix job cancelled before its matrix expanded has the bare
            # name; the legs of a newer run answer for it.
            if verdict == "cancelled" and any(d.startswith(f"{name} (") for d in decided):
                continue
            decided.add(name)
            if verdict not in ("success", "neutral"):
                failed.append(f"{run['name']} / {name}: {verdict}: {job['html_url']}")
        by_pr |= newly_by_pr
    return [], failed


class Main:
    """main's state, read through `get` (the GitHub API, or a test's fake)."""

    def __init__(self, get: Get):
        self.get = get
        self._jobs: dict[tuple[int, int], list[dict]] = {}
        self._passed: dict[tuple[int, int], list[str]] = {}

    def jobs(self, run: dict) -> list[dict]:
        # A finished attempt's jobs don't change; a re-run is a new attempt.
        key = (run["id"], run["run_attempt"])
        if key in self._jobs:
            return self._jobs[key]
        found = pr_tested.all_jobs(self.get, run["id"])
        if run["status"] == "completed":
            self._jobs[key] = found
        return found

    def passed_in_pr(self, run: dict) -> list[str]:
        """The jobs this run's PR passed on the same files, if it says so."""
        key = (run["id"], run["run_attempt"])
        if key not in self._passed:
            jobs: list[str] = []
            for a in self.get(f"actions/runs/{run['id']}/artifacts?per_page=100")["artifacts"]:
                if a["name"].startswith(pr_tested.PROOF):
                    jobs = pr_tested.passed(pr_tested.all_jobs(self.get, int(a["name"][len(pr_tested.PROOF):])))
            self._passed[key] = jobs
        return self._passed[key]

    def state(self) -> tuple[str, list[str], list[str]]:
        """(main's tip, waiting, failed). Green is both lists empty."""
        shas = commits_since_release(self.get("commits?sha=main&per_page=100"))
        order = {sha: i for i, sha in enumerate(shas)}
        waiting: list[str] = []
        failed: list[str] = []
        for wf in WORKFLOWS:
            got = self.get(f"actions/workflows/{wf}/runs?branch=main&event=push&per_page=100")
            runs = [r for r in got["workflow_runs"] if r["head_sha"] in order]
            runs.sort(key=lambda r: order[r["head_sha"]])
            if wf == EVERY_PUSH and (not runs or runs[0]["head_sha"] != shas[0]):
                waiting.append(f"{wf} has not started on {shas[0][:8]}")
            w, f = judge(runs, self.jobs, self.passed_in_pr)
            waiting += w
            failed += f
        return shas[0], waiting, failed


def wait_for_green(
    main: Main,
    *,
    timeout: float,
    interval: float,
    settle: float,
    once: bool = False,
    sleep: Callable[[float], None] = time.sleep,
    now: Callable[[], float] = time.monotonic,
    out: Callable[[str], None] = print,
) -> int:
    """0 when main is green, 1 when it isn't or never got there."""
    end = now() + timeout
    green_at = None  # the tip the previous look found green
    last = None
    while True:
        try:
            tip, waiting, failed = main.state()
        except (urllib.error.URLError, TimeoutError) as e:
            # One failed read is no verdict on main. HTTPError included: a
            # rate limit or a 5xx passes.
            out(f"could not read main's state ({e}); trying again")
            tip, waiting, failed, green_at = "", ["the GitHub API"], [], None
            if once:
                return 1
        if failed:
            out(f"main is not green at {tip[:8]}:")
            for f in failed:
                out(f"  {f}")
            for w in waiting:
                out(f"  (unfinished, so not judged) {w}")
            out("Push a fix, or re-run the job on main if it was a flake; this check then"
                " re-runs. A failed `changes`, a run without jobs or a failed Android `release`"
                " is cleared only by a re-run. If that can't pass, check the rest of main and"
                " label the release PR release-without-green-main.")
            return 1
        if not waiting:
            # Seen twice: the other workflows' runs of a new push can appear
            # a few seconds after CI's.
            if once or green_at == tip:
                out(f"main is green at {tip[:8]}")
                return 0
            green_at = tip
            sleep(settle)
            continue
        green_at = None
        if waiting != last:
            out("waiting for:")
            for w in waiting:
                out(f"  {w}")
            last = waiting
        if once or now() >= end:
            out("main's runs have not finished")
            return 1
        sleep(interval)


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--once", action="store_true", help="look once instead of waiting")
    p.add_argument("--timeout", type=float, default=290 * 60, help="seconds to wait")
    # GITHUB_TOKEN gets 1000 requests an hour for the whole repository; a
    # look costs about five, and one or two more per unfinished run.
    p.add_argument("--interval", type=float, default=120)
    p.add_argument("--settle", type=float, default=30)
    a = p.parse_args()
    sys.stdout.reconfigure(line_buffering=True)
    get = pr_tested.github(os.environ["GITHUB_REPOSITORY"], os.environ["GH_TOKEN"])
    return wait_for_green(Main(get), timeout=a.timeout, interval=a.interval, settle=a.settle, once=a.once)


if __name__ == "__main__":
    sys.exit(main())
