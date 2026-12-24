#!/bin/bash
# THE CHECK HALF, once per finished change, on ANY worktree:
#   tools/gen/run-check.sh <worktree> <name> ['{"stored-key":"value"}'] ['{"press":{},"pairing":{},"tuning":{}}']      e.g. run-check.sh ~/music-companion/.claude/worktrees/w9-presses presses '{"scan-aligner":"hybrid"}'
# The third argument is what a viewer has stored (localStorage): how a change that is off by default is turned on. '{}' or nothing = the defaults.
# The fourth is laid over the options the app builds, for a change that has no stored key yet.
# Writes ~/data/sync-bench/wave9/generalise/check/<name>/TABLE.md + pooled.json + rows/ (never look at rows/ while tuning), and a line in check/RUNS.log.
# DEV=1 runs the same thing on the dev half; ONLY=<id,...> on some items (smoke test). JOBS (4), TABS (3: pages read side by side), PORT (5310).
set -euo pipefail
W=$(cd "$1" && pwd); NAME=$2; STORE=${3:-}; STORE=${STORE:-"{}"}; EXTRA=${4:-}; HERE=$(cd "$(dirname "$0")" && pwd); G=$HOME/data/sync-bench/wave9/generalise; J=${JOBS:-4}
[ -d "$W/node_modules" ] || { echo "$W has no node_modules (link the one w5-main uses)"; exit 2; }
if [ "${DEV:-}" = 1 ]; then S=(--split dev); OUT=$G/out/$NAME; else S=(--split check --unseal); OUT=$G/check/$NAME; fi
mkdir -p "$OUT" "$G/check"; python3 -I "$HERE/split.py" --verify
echo "$(date '+%F %T') $NAME ${S[*]} ${ONLY:-all} $W $(git -C "$W" rev-parse --short HEAD)$(git -C "$W" diff --quiet HEAD -- src public || echo +dirty) store $STORE extra ${EXTRA:-none}" >> "$G/check/RUNS.log"
python3 "$HOME/.local/share/usage-guard/heavy.py" "$J" -- node "$HERE/e2e.mjs" all --root "$W" "${S[@]}" --store "$STORE" ${EXTRA:+--extra "$EXTRA"} --jobs "$J" --tabs "${TABS:-3}" --port "${PORT:-5310}" --out "$OUT" ${ONLY:+--only "$ONLY"} > "$OUT/run.log" 2>&1 || { tail -20 "$OUT/run.log"; exit 1; }
cat "$OUT/TABLE.md"
