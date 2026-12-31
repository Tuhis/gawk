#!/usr/bin/env bash
# Tests for android-apk.sh, with a scratch repository and a fake `gh`: no
# network, nothing touched in the real checkout. Run from the repo root.
set -euo pipefail
script=$(cd "$(dirname "$0")" && pwd)/android-apk.sh
t=$(mktemp -d)
trap 'rm -rf "$t"' EXIT
fail=0
check() { # check <what> <want> <got>
  if [ "$2" = "$3" ]; then echo "  ok    $1"; else echo "  FAIL  $1: want '$2', got '$3'"; fail=1; fi
}
differs() { # differs <what> <a> <b>
  if [ "$2" != "$3" ]; then echo "  ok    $1"; else echo "  FAIL  $1: both '$2'"; fail=1; fi
}

mkdir "$t/repo" && cd "$t/repo"
git init -q -b main .
git config user.email ci@example.invalid
git config user.name ci
put() { mkdir -p "$(dirname "$1")"; echo "$2" > "$1"; git add -A; git commit -q -m "$1"; }
put gawk-android/a 1
put gawk-rust-core/a 1
put assets/icon/android/a 1
put .github/actions/android-container-setup/a 1
put .github/workflows/android.yml 1
first=$(bash "$script" name)
put gawk-server/internal/hub.go 1
check "a relay change keeps the name" "$first" "$(bash "$script" name)"
prev=$first
for p in gawk-android/a gawk-rust-core/new assets/icon/android/a \
  .github/actions/android-container-setup/a .github/workflows/android.yml; do
  put "$p" 2
  now=$(bash "$script" name)
  differs "a change to $p changes it" "$prev" "$now"
  prev=$now
done
git rm -rq assets/icon/android && git commit -q -m gone
if bash "$script" name >/dev/null 2>&1; then got=passed; else got=failed; fi
check "a missing input is an error" failed "$got"

mkdir "$t/bin"
cat > "$t/bin/gh" <<'G'
#!/usr/bin/env bash
[ -z "${FAKE_DOWN:-}" ] || exit 1
case "$2" in
  *artifacts*) jq -r "$4" "$FAKE/artifacts.json" ;;
  *) jq -r "$4" "$FAKE/run-${2##*/}.json" ;;
esac
G
chmod +x "$t/bin/gh"
export PATH="$t/bin:$PATH" FAKE="$t" GITHUB_REPOSITORY=o/r GITHUB_REPOSITORY_ID=7
art() { # art <run> <branch> <repo id> <expired>
  echo "{\"expired\":$4,\"workflow_run\":{\"id\":$1,\"head_branch\":\"$2\",\"head_repository_id\":$3}}"
}
run() { echo "{\"event\":\"$2\",\"path\":\"$3\"}" > "$t/run-$1.json"; }
list() { local IFS=,; echo "{\"artifacts\":[$*]}" > "$t/artifacts.json"; }
wf=.github/workflows/android.yml
run 1 push $wf; run 2 workflow_dispatch $wf; run 3 push .github/workflows/other.yml
lookup() { bash "$script" find x; }
list "$(art 1 main 7 false)"; check "main's push is used" 1 "$(lookup)"
list "$(art 1 main 7 true)"; check "an expired one is not" "" "$(lookup)"
list "$(art 1 main 8 false)"; check "a fork's main is not" "" "$(lookup)"
list "$(art 1 feature 7 false)"; check "a branch's is not" "" "$(lookup)"
list "$(art 2 main 7 false)"; check "a manual run's is not" "" "$(lookup)"
list "$(art 3 main 7 false)"; check "another workflow's is not" "" "$(lookup)"
list "$(art 2 main 7 false)" "$(art 1 main 7 false)"; check "the first good one is" 1 "$(lookup)"
list; check "none found" "" "$(lookup)"
check "GitHub not answering means none found" "" "$(FAKE_DOWN=1 lookup)"
exit "$fail"
