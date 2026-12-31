#!/bin/bash
# The token drift check (docs/99 D19, after docs/70 K10). Every colour in
# Theme.kt is written
# exactly as its source writes it, and the comment after it names that source:
#
#   val bg = css("#0a0b0d") // global.css --bg
#   val s3 = css("#1d2029") // main.slint s3
#
# This reads each such line, looks the name up in gawk-app's global.css or
# in main.slint's `global T`, and fails on any value that differs, character
# for character, or on a colour with no source named. CI runs it in
# android.yml.
#
#   gawk-android/scripts/check-theme.sh [Theme.kt [global.css [main.slint]]]
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
theme="${1:-$root/gawk-android/app/src/main/kotlin/fi/ioio/gawk/ui/Theme.kt}"
css="${2:-$root/gawk-app/src/styles/global.css}"
slint="${3:-$root/gawk-broadcast-desktop/crates/ui/main.slint}"

token='^[[:space:]]*val ([A-Za-z0-9]+) = css\("([^"]+)"\) // (global\.css|main\.slint) ([A-Za-z0-9-]+)[[:space:]]*$'
colour='= css\("'
file=Theme.kt
object=Tokens
doc="docs/99 D19"

. "$root/tools/theme/check-tokens.sh"
