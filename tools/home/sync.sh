#!/usr/bin/env bash
# Keeps a home server on the newest Slotly that passed every test (GitHub branch `live`, see .github/workflows/publish.yml).
# It runs when a push asks for it with the file `now` (after-push.sh), and once at start-up and at night for anything missed;
# tools/home/install.sh sets that up. It never touches the library or settings.
#
#   sync.sh         builds a new version in its own folder, tries it on another port, then puts it in place
#   sync.sh check   after the restart: does Slotly answer? If not, the version before comes back
#
# Restarting the service needs root, so this script only asks for it with the file `restart`; slotly-sync.service does it.
set -euo pipefail
export PATH="$HOME/.local/bin:$PATH"
repo="${SLOTLY_REPO:-$HOME/slotly}" port="${SLOTLY_PORT:-5199}" state="${SLOTLY_SYNC_DIR:-$HOME/.slotly-sync}"
next="$state/next" before="$state/before"
mkdir -p "$state"
exec 9>"$state/lock"; flock -w 1800 9 || exit 0
cd "$repo"
answers() { for _ in $(seq 60); do curl -fs -m 5 -o /dev/null "http://127.0.0.1:$1/" && curl -fs -m 5 -o /dev/null "http://127.0.0.1:$1/api/slicer/status" && return 0; sleep 0.5; done; return 1; }
# Waits up to two hours for a plate that is being sliced: a restart would lose it.
idle() { for i in $(seq 1440); do pgrep -u "$(id -u)" -fi '(^|/)prusa-?slicer' >/dev/null || return 0; [ "$i" = 1 ] && echo "Waiting until the plate is sliced"; sleep 5; done; echo "Not updated: still slicing."; return 1; }

if [ "${1:-}" = check ]; then
  [ -e "$state/restart" ] || exit 0
  rm "$state/restart"
  if answers "$port"; then echo "Slotly answers: $(git log -1 --format='%h %s')"; exit 0; fi
  [ -e "$before/commit" ] || { echo "Slotly does not answer."; exit 1; }
  echo "Slotly does not answer with $(git rev-parse --short HEAD): going back to $(cut -c1-7 "$before/commit")."
  for d in dist node_modules; do rm -rf "${repo:?}/$d"; mv "$before/$d" "$repo/$d"; done
  git reset --quiet --hard "$(cat "$before/commit")"
  rm -rf "$before"; touch "$state/restart"; exit 0
fi

rm -f "$state/now"
git fetch --quiet origin live
new=$(git rev-parse FETCH_HEAD) old=$(git rev-parse HEAD)
[ "$new" != "$old" ] || exit 0
[ -z "$(git status --porcelain)" ] || { echo "Not updated: $repo has changes of its own."; exit 1; }
git merge-base --is-ancestor "$old" "$new" || { echo "Not updated: $repo has commits that are not on GitHub."; exit 1; }
tries=$(grep -c "^$new$" "$state/tries" 2>/dev/null || true)
[ "${tries:-0}" -lt 3 ] || exit 0  # failed three times: wait for the next version
echo "$new" >>"$state/tries"

echo "Building ${new:0:7}"
rm -rf "$next"; mkdir "$next"; git archive "$new" | tar -x -C "$next"
( cd "$next" && npm ci --no-audit --no-fund --loglevel=error && npm run build -- --logLevel error )

# Start it once with an empty library and without a printer, before it replaces the version that works.
empty=$(mktemp -d); trial=$((port - 1))
( cd "$next" && exec env -i HOME="$empty" PATH="$PATH" SLOTLY_LIBRARY_DIR="$empty/library" SLOTLY_SLICER_DIR="$empty/slicer" SLOTLY_PRINTER=http://127.0.0.1:9 \
    node node_modules/vite/bin/vite.js preview --host 127.0.0.1 --port "$trial" --strictPort ) 9>&- >"$state/trial.log" 2>&1 & pid=$!
ok=; answers "$trial" && kill -0 "$pid" 2>/dev/null && ok=1
kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; rm -rf "$empty"
[ "$ok" ] || { echo "Not updated: the new version does not start. See $state/trial.log"; exit 1; }
idle

rm -rf "$before"; mkdir "$before"; echo "$old" >"$before/commit"
touch "$state/restart"
for d in dist node_modules; do mv "$repo/$d" "$before/$d"; mv "$next/$d" "$repo/$d"; done
git merge --quiet --ff-only "$new"
rm -rf "$next"
echo "In place: $(git log -1 --format='%h %s')"
