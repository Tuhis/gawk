#!/usr/bin/env python3
"""Which jobs has this push to main already passed, in its own pull request?

A squash merge onto the commit a PR was tested against has exactly the files
the PR's run tested, and running the same job on them again tells nothing new.
A merge onto a main that has moved is a combination nobody tested: its tree
differs, nothing is found here, and everything runs.

    pr_tested.py tree              the artifact name for the checked-out tree
    pr_tested.py jobs <workflow>   on a push to main: writes `jobs` (a JSON
                                   list) and `run` to $GITHUB_OUTPUT

A PR's run records the tree it tests by uploading an artifact with that name
(the `changes` jobs). A push looks for a run that recorded its own tree. Only a
pull_request run of the same workflow file, from a branch of this repository,
counts: a fork's run can upload any name it likes. Of several, the newest
decides. A job counts when it succeeded; a matrix, when every leg did.

Anything unexpected, a failed API call included, means "none": the jobs run.

Release commits need no special case. The release PR skips these jobs, and a
skipped job isn't a passed one, so the push that attaches files runs them.

Standard library only, like the other tools CI calls.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import urllib.request
from typing import Callable

Get = Callable[[str], object]

# The artifact a main run leaves when it skipped jobs its PR had passed, so
# that main_green.py can count those passes: this, then the PR's run ID.
PROOF = "passed-in-pr-run-"


def github(repo: str, token: str) -> Get:
    def get(path: str) -> object:
        req = urllib.request.Request(
            f"https://api.github.com/repos/{repo}/{path}",
            headers={
                "Authorization": f"Bearer {token}",
                "Accept": "application/vnd.github+json",
                "X-GitHub-Api-Version": "2022-11-28",
            },
        )
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.load(r)

    return get


def all_jobs(get: Get, run_id: int) -> list[dict]:
    found: list[dict] = []
    page = 1
    while True:
        got = get(f"actions/runs/{run_id}/jobs?per_page=100&page={page}")
        found += got["jobs"]
        if not got["jobs"] or len(found) >= got["total_count"]:
            return found
        page += 1


def base_name(job: str) -> str:
    """A matrix leg's job: `bridge (1.5)` is a leg of `bridge`."""
    return job.split(" (", 1)[0]


def passed(jobs: list[dict]) -> list[str]:
    """The jobs that succeeded, in every leg."""
    names = {base_name(j["name"]) for j in jobs}
    not_passed = {base_name(j["name"]) for j in jobs if j["conclusion"] != "success"}
    return sorted(names - not_passed)


def find_run(get: Get, repo_id: int, workflow: str, artifact: str) -> int | None:
    got = get(f"actions/artifacts?name={artifact}&per_page=100")
    ids = {
        a["workflow_run"]["id"]
        for a in got["artifacts"]
        if a["workflow_run"]["head_repository_id"] == repo_id
    }
    for run_id in sorted(ids, reverse=True):
        run = get(f"actions/runs/{run_id}")
        if run["event"] == "pull_request" and run["path"] == f".github/workflows/{workflow}":
            return run_id
    return None


def tree_artifact() -> str:
    tree = subprocess.run(
        ["git", "rev-parse", "--verify", "HEAD^{tree}"], check=True, capture_output=True, text=True
    ).stdout.strip()
    return f"tested-tree-{tree}"


def main(argv: list[str]) -> int:
    if argv == ["tree"]:
        print(tree_artifact())
        return 0
    if len(argv) != 2 or argv[0] != "jobs":
        print("usage: pr_tested.py tree | jobs <workflow file>", file=sys.stderr)
        return 2
    run, jobs = None, []
    try:
        get = github(os.environ["GITHUB_REPOSITORY"], os.environ["GH_TOKEN"])
        run = find_run(get, int(os.environ["GITHUB_REPOSITORY_ID"]), argv[1], tree_artifact())
        if run is not None:
            jobs = passed(all_jobs(get, run))
    except Exception as e:  # whatever it was, the safe answer is to run the jobs
        print(f"::warning::could not look up the pull request's run, so every job runs: {e!r}")
        run, jobs = None, []
    print(f"This tree was tested in run {run}: {jobs}" if run else "No pull request run tested this tree.")
    with open(os.environ["GITHUB_OUTPUT"], "a") as out:
        out.write(f"run={run or ''}\njobs={json.dumps(jobs)}\n")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
