#!/usr/bin/env bash
# Render headless screenshots: tools/shoot.sh <id> <fold> [az] [el] [base-url]
# Writes shots/<id>_f<fold>_az<az>[_el<el>].png (el: viewer default if omitted), appends the path to shots/READY,
# console log next to it.
set -euo pipefail
id=$1 fold=$2 az=${3:-35} el=${4:-} base=${5:-http://127.0.0.1:8799/}
cd "$(dirname "$0")/.."
mkdir -p shots
out="shots/${id}_f${fold}_az${az}${el:+_el$el}.png"
google-chrome-stable --headless=new --use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader \
  --hide-scrollbars --window-size=1400,900 --virtual-time-budget=8000 \
  --enable-logging=stderr --v=0 --user-data-dir="$(mktemp -d)" \
  --screenshot="$PWD/$out" "${base}?box=${id}&fold=${fold}&az=${az}${el:+&el=$el}" 2> "${out%.png}.log"
grep -h "CONSOLE\|:ERROR:" "${out%.png}.log" || true
echo "$out" >> shots/READY
echo "$out"
