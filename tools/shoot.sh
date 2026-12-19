#!/usr/bin/env bash
# Render headless screenshots: tools/shoot.sh <id> <fold> [az] [el] [base-url]
# Writes shots/<id>_f<fold>_az<az>[_el<el>].png (el: viewer default if omitted; may be negative), appends the path
# to shots/READY, console log next to it. Goes through tools/headless.py: one Chrome at a time, temp profile removed.
# Adds preview=1 so boxes not in any release yet render too (honoured on preview hosts only, e.g. 127.0.0.1).
set -euo pipefail
id=$1 fold=$2 az=${3:-35} el=${4:-} base=${5:-http://127.0.0.1:8799/}
cd "$(dirname "$0")/.."
mkdir -p shots
out="shots/${id}_f${fold}_az${az}${el:+_el$el}.png"
python3 tools/headless.py "${base}?box=${id}&fold=${fold}&az=${az}${el:+&el=$el}&preview=1" "$out" --log "${out%.png}.log"
echo "$out" >> shots/READY
echo "$out"
