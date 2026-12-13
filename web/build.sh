#!/bin/sh
# Builds the website (GitHub Pages) from the app's own screens in app/src/main/assets.
# The map key comes from the MAPS_WEB_KEY secret when the site is published; it is never stored in the repo.
set -e
OUT=${1:-site}
rm -rf "$OUT"; mkdir -p "$OUT"
cp app/src/main/assets/*.html app/src/main/assets/*.js "$OUT"/
cp web/favicon.svg "$OUT"/
# the key as a JavaScript string (escaped safely)
printf 'window.MAPS_WEB_KEY = %s;\n' "$(printf '%s' "${MAPS_WEB_KEY:-}" | python3 -c 'import json,sys; print(json.dumps(sys.stdin.read()))')" > "$OUT/config.js"
# load the key before the app, add the icon and a description for link previews
python3 - "$OUT/index.html" <<'PY'
import sys
p = sys.argv[1]; s = open(p).read()
head = ('<link rel="icon" href="favicon.svg" type="image/svg+xml">\n'
        '<meta name="description" content="Draw your roof on the satellite map and see how many solar panels fit, what they produce, the savings, payback and battery options.">\n'
        '<meta name="theme-color" content="#0D1321">\n')
s = s.replace('<title>', head + '<title>', 1)
i = s.find('<script src="')
assert i > 0, 'no script tag'
s = s[:i] + '<script src="config.js"></script>\n' + s[i:]
open(p, 'w').write(s)
PY
echo "website built in $OUT"
