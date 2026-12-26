#!/usr/bin/env bash
# Runs in the background on the computer that pushed (.githooks/pre-push): waits for GitHub's tests, then tells the home
# server to update now, and reports with a notification. The log is .git/after-push.log.
set -uo pipefail
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
home=$(git config slotly.home)
unset $(git rev-parse --local-env-vars)
sha=$1 short=${1:0:7}
say() {
  echo "$(date '+%F %T') $*"
  command -v osascript >/dev/null && osascript -e 'on run a' -e 'display notification (item 1 of a) with title "Slotly"' -e 'end run' "$*" >/dev/null
  return 0
}
run() { gh run list -c "$sha" -b main -w publish.yml -L 1 --json databaseId,status,conclusion -q '.[0]|select(.)|"\(.databaseId) \(.status) \(.conclusion)"' 2>/dev/null; }

id='' state='' result=''
for i in $(seq 200); do
  read -r id state result <<<"$(run)"
  [ "$state" = completed ] && break
  [ -z "$id" ] && [ "$i" -gt 30 ] && { echo "$(date '+%F %T') $short did not arrive on GitHub."; exit 0; }
  sleep 4
done
[ "$result" = success ] || { say "Version $short did not pass the tests on GitHub. Nothing was changed."; exit 1; }
[ "$(git ls-remote origin refs/heads/live | cut -f1)" = "$sha" ] || exit 0  # a newer push takes over

site=$(gh run view "$id" --json jobs -q '.jobs[]|select(.name=="public").steps[]|select(.name|startswith("The website")).conclusion')
# shellcheck disable=SC2086
ssh -o BatchMode=yes -o ConnectTimeout=10 $home "
  if systemctl is-active -q slotly-sync.path; then touch ~/.slotly-sync/now; else bash ~/slotly/tools/home/sync.sh; fi
  for i in \$(seq 170); do
    [ \"\$(git -C ~/slotly rev-parse HEAD)\" = $sha ] && [ ! -e ~/.slotly-sync/restart ] && exit 0
    sleep 2
  done; exit 1"
server=$?
if [ "$site" = success ] && [ $server = 0 ]; then say "Version $short is live: public site and home server."
elif [ $server = 0 ]; then say "Version $short is on your home server. The public site was not updated."
elif [ "$site" = success ]; then say "Version $short is on the public site. Your home server has not updated yet."
else say "Version $short passed, but neither the public site nor your home server has updated yet."; fi
