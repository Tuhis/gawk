#!/bin/bash
# The token drift check (docs/70 K10). Every colour in Theme.swift is written
# exactly as its source writes it, and the comment after it names that source:
#
#   static let bg = Color(css: "#0a0b0d") // global.css --bg
#   static let s3 = Color(css: "#1d2029") // main.slint s3
#
# This reads each such line, looks the name up in gawk-app's global.css or
# in main.slint's `global T`, and fails on any value that differs, character
# for character, or on a colour with no source named. CI runs it in ios.yml.
#
#   gawk-ios/scripts/check-theme.sh [Theme.swift [global.css [main.slint]]]
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
theme="${1:-$root/gawk-ios/app/Gawk/Design/Theme.swift}"
css="${2:-$root/gawk-app/src/styles/global.css}"
slint="${3:-$root/gawk-broadcast-desktop/crates/ui/main.slint}"

token='^[[:space:]]*static let ([A-Za-z0-9]+) = Color\(css: "([^"]+)"\) // (global\.css|main\.slint) ([A-Za-z0-9-]+)[[:space:]]*$'
colour='Color\(css: "'
file=Theme.swift
object=Theme
doc="docs/70 §3.1"

. "$root/tools/theme/check-tokens.sh"
