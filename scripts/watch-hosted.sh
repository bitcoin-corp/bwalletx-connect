#!/bin/sh
# The same check from a machine that isn't GitHub's, with a message to a person (docs/HOSTED.md, "The watcher"). For cron, every 15 minutes:
#   ALERT_URL=<an ntfy topic's address> ALERT_TOKEN=<its access token, if it needs one> STATE_DIR=<a folder it may write> sh watch-hosted.sh
# It needs Node 22 and check-hosted.mjs beside it. An alarm is sent at once, again when it changes, and every hour until it is over, also when
# the host then keeps the check out. Not being able to check, with no alarm before it, is sent after four times in a row, and once a day from then on: somebody may be keeping the check out. So is a change to the list itself: whoever could deploy could also try to change the list.
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
STATE_DIR=${STATE_DIR:-$HOME/.hosted-watch}
LIST=${LIST:-https://raw.githubusercontent.com/bitcoin-corp/bwalletx-connect/main/cdn/releases.json}
HOST=${HOST:-https://connect.bwalletx.com}
NODE=${NODE:-node}
mkdir -p "$STATE_DIR"

send() { # priority, title, text
  [ -n "${ALERT_URL:-}" ] || { echo "$2: $3"; return 0; }
  printf '%s\n' "$3" | curl -fsS -m 15 --retry 2 ${ALERT_TOKEN:+-H "Authorization: Bearer $ALERT_TOKEN"} -H "Title: $2" -H "Priority: $1" --data-binary @- "$ALERT_URL" >/dev/null
}
get() { cat "$STATE_DIR/$1" 2>/dev/null; }
put() { printf '%s' "$2" >"$STATE_DIR/$1"; }

report=$("$NODE" "$HERE/check-hosted.mjs" --host "$HOST" --list "$LIST" ${CHECK_ARGS:-} 2>&1); code=$?
now=$(date +%s); report=$(printf '%s' "$report" | head -c 3500); print=$(printf '%s' "$report" | grep -v '^  seen: ' | cksum | cut -d' ' -f1); was=$(get alarm); last=$(get sent)

case $code in
  3|2)
    missed=$(get missed); missed=$((${missed:-0} + 1)); put missed "$missed"
    if [ -n "$was" ]; then # it was an alarm, and nobody has seen it end
      if [ $((now - ${last:-0})) -ge 3600 ]; then send urgent 'ALARM: the hosted connect script, and now it can not be checked' "$report" && put sent "$now"; fi
    elif [ $((missed % 96)) = 4 ]; then send high 'The hosted connect script could not be checked for an hour' "$report" || put missed $((missed - 1)); fi ;;
  0)
    put missed 0
    if [ -n "$was" ]; then send default 'The hosted connect script is as released again' "$report" && put alarm '' && put sent 0; fi ;;
  *) # 1, or it crashed: nothing the host answers may keep this quiet
    put missed 0
    # Kept only once it was really sent, so a message that failed is tried again next time
    if [ "$was" != "$print" ] || [ $((now - ${last:-0})) -ge 3600 ]; then send urgent 'ALARM: the hosted connect script' "$report" && put alarm "$print" && put sent "$now"; fi ;;
esac

case $LIST in https:*) list=$(curl -fsS -m 15 "$LIST" 2>/dev/null) ;; *) list=$(cat "$LIST" 2>/dev/null) ;; esac
if [ -n "$list" ]; then
  print=$(printf '%s' "$list" | cksum | cut -d' ' -f1); was=$(get list)
  if [ -z "$was" ]; then put list "$print"; elif [ "$was" != "$print" ]; then send default 'The list of released connect scripts changed' 'Was it us? See the history of cdn/releases.json.' && put list "$print"; fi
fi
exit "$code"
