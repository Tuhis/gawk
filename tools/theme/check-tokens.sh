# shellcheck shell=bash
# The token drift check of the iOS and Android themes, sourced by
# gawk-ios/scripts/check-theme.sh (docs/70 K10) and
# gawk-android/scripts/check-theme.sh (docs/99 D19), which say how a colour
# is written there. It reads each such line, looks the name after it up in
# gawk-app's global.css or in main.slint's `global T`, and fails on any value
# that differs, character for character, or on a colour with no source named.
#
# The caller sets:
#   theme, css, slint  the three files
#   colour             a grep pattern for every line that holds a colour
#   token              a bash regex for a well-formed one: name, value,
#                      source file, source name
#   file, object, doc  for the messages: the theme's file and type, and the
#                      rule's home
# macOS runs this too, so keep it to bash 3.2.

# The value a source gives `key`, as written, without the trailing `;`.
source_value() {
  case "$1" in
    global.css)
      sed -nE "s/^[[:space:]]*$2:[[:space:]]*([^;]*);.*$/\1/p" "$css" | head -1
      ;;
    main.slint)
      # Only `global T { … }`: other globals reuse the property names.
      awk '/^global T \{/ { on = 1; next } on && /^\}/ { exit } on' "$slint" |
        sed -nE "s/^[[:space:]]*out property <color> $2:[[:space:]]*([^;]*);.*$/\1/p" | head -1
      ;;
  esac
}

checked=0
failed=0
while IFS= read -r line; do
  if [[ $line =~ $token ]]; then
    name="${BASH_REMATCH[1]}" value="${BASH_REMATCH[2]}"
    src="${BASH_REMATCH[3]}" key="${BASH_REMATCH[4]}"
    want="$(source_value "$src" "$key")"
    if [ -z "$want" ]; then
      echo "$object.$name: $src has no $key" >&2
      failed=1
    elif [ "$value" != "$want" ]; then
      echo "$object.$name is \"$value\", but $src $key is \"$want\"" >&2
      failed=1
    fi
    checked=$((checked + 1))
  else
    echo "a colour with no source named (\`// global.css --name\` or \`// main.slint name\`):" >&2
    echo "  $line" >&2
    failed=1
  fi
done < <(grep -E "$colour" "$theme")

if [ "$checked" -eq 0 ]; then
  echo "no tokens found in $theme" >&2
  exit 1
fi
if [ "$failed" -ne 0 ]; then
  echo "$file has drifted from the tokens it copies ($doc)." >&2
  exit 1
fi
echo "$file: $checked tokens match global.css and main.slint"
