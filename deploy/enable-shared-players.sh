#!/usr/bin/env bash
# One-time cutover on the co-located production services. Run as the ECS operator.
set -Eeuo pipefail
umask 077
[[ $EUID == 0 && ${1:-} == --apply && ${2:-} =~ ^[0-9a-f]{40}$ && ${3:-} =~ ^[0-9a-f]{40}$ ]] || { echo 'usage: --apply website-sha shadow-sha' >&2; exit 2; }
web=/opt/01player-runtime/current
shadow=/opt/01player-shadow/current
data=/var/lib/01player-runtime
player=/var/lib/01player-shadow/personal
node=/opt/node-v24.16.0-linux-x64/bin/node
snapshot=/usr/local/lib/01player-release/operations/snapshot.py
gate=/var/lib/01player-release/maintenance
projection=/var/lib/01player-ordinary-index
wconf=/etc/systemd/system/01player-community.service.d/70-shared-players.conf
sconf=/etc/systemd/system/01player-shadow.service.d/70-shared-players.conf
testport=/run/systemd/system/01player-shadow.service.d/99-private-cutover-port.conf
portenv=/run/01player-shared-cutover-port.env
exec 8>/var/lib/01player-release/deploy.lock; flock -n 8
exec 9>/run/lock/01player-shadow-release.lock; flock -n 9
[[ $(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["commit"])' "$web/release.json") == "$2" && $(cat "$shadow/REVISION") == "$3" ]]
[[ -r "$web/server/player-login-index.mjs" && -r "$snapshot" && -r "$player/community.json" ]]
for path in "$wconf" "$sconf" "$gate" "$testport" "$portenv" "$projection"; do [[ ! -e $path && ! -L $path ]] || { echo "already present: $path"; exit 1; }; done
for svc in 01player-community 01player-cms 01player-shadow; do systemctl is-active --quiet "$svc"; done
[[ $(cat /etc/01player-runtime/community-upstream.inc) == 'proxy_pass http://127.0.0.1:4173;' ]]
! ss -lntH | awk '{print $4}' | grep -q ':41961$' || { echo 'validation port occupied'; exit 1; }
website_id=$("$node" -e "process.stdout.write(JSON.parse(require('fs').readFileSync(process.argv[1])).instanceId)" "$data/community/community.json")
[[ $website_id =~ ^[a-fA-F0-9-]{36}$ ]]
reconcile() {
  "$node" "$shadow/deploy/import-ordinary-players.mjs" "$@" |
    python3 -c 'import json,sys; r=json.load(sys.stdin); assert type(r.get("added")) is int and r["added"]>=0; print(r["added"])'
}
reconcile "$data/community/community.json" "$player/community.json" >/dev/null
stage=$(mktemp -d /var/backups/01player-cutover.XXXXXXXX)
verify=$(mktemp -d "$stage/check.XXXXXXXX")
# DB snapshot includes media. Require space for the snapshot and its isolated restoration.
need=$(du -sb "$data" "$player" | awk '{n+=$1}END{print n*3+134217728}')
free=$(df -PB1 "$stage" | awk 'END{print $4}')
awk -v a="$free" -v b="$need" 'BEGIN{exit !(a>b)}'
owned_gate=0; publication=0; changed=0
cleanup() {
  local status=$?
  trap - EXIT
  if ((status!=0 && owned_gate && !publication)); then
    set +e
    systemctl stop 01player-shadow 01player-cms 01player-community || exit 1
    if ((changed)); then
      cp -p "$stage/website.identity.original" "$data/community/.identity.rollback" && mv -f "$data/community/.identity.rollback" "$data/community/community.json" || exit 1
      cp -p "$stage/shadow.identity.original" "$player/.identity.rollback" && mv -f "$player/.identity.rollback" "$player/community.json" || exit 1
    fi
    rm -f "$testport" "$portenv" "$sconf" "$wconf"
    if [[ -d $projection ]]; then rm -f "$projection/players.json"; rmdir "$projection"; fi
    systemctl daemon-reload && systemctl start 01player-community 01player-cms 01player-shadow || exit 1
    for port in 4173 4186; do curl -fsS --retry 12 --retry-connrefused --max-time 3 "http://127.0.0.1:$port/api/community/health" >/dev/null || exit 1; done
    rm -f "$gate"; echo 'Rolled back before reopening public access.' >&2
  fi
  if ((status!=0 && publication)); then echo 'Cutover reached the public start. Preserve live state and repair forward.' >&2; fi
  exit "$status"
}
trap cleanup EXIT
(set -o noclobber; : > "$gate"); owned_gate=1
systemctl stop 01player-cms 01player-community 01player-shadow
cp -p "$data/community/community.json" "$stage/website.identity.original"
cp -p "$player/community.json" "$stage/shadow.identity.original"
python3 -B "$snapshot" backup "$data" "$stage/website" --release "$(readlink -f "$web")"
python3 -B "$snapshot" verify "$stage/website"
python3 -B "$snapshot" restore "$stage/website" "$verify/website"
archive=$(runuser -u 01player-shadow -- env PLAYER_DATA_DIR="$player" "$node" "$shadow/server/maintenance.mjs" backup)
"$node" "$shadow/server/maintenance.mjs" restore "$archive" "$verify/shadow"
"$node" "$shadow/server/maintenance.mjs" check "$verify/shadow/player.sqlite" > "$stage/restore-check.json"
expected_added=$(reconcile "$verify/website/community/community.json" "$verify/shadow/community.json" --apply)
[[ $(reconcile "$verify/website/community/community.json" "$verify/shadow/community.json") == 0 ]]
echo "Verified backup: $stage and $archive"
changed=1
[[ $(reconcile "$data/community/community.json" "$player/community.json" --apply) == "$expected_added" ]]
[[ $(reconcile "$data/community/community.json" "$player/community.json") == 0 ]]
echo "Verified ordinary accounts imported: $expected_added"
install -d -o 01player-runtime -g 01player-shadow -m 2750 "$projection"
install -d -m 0755 "$(dirname "$sconf")" "$(dirname "$wconf")" "$(dirname "$testport")"
printf '[Service]\nReadWritePaths=%s\nEnvironment=COMMUNITY_PLAYER_INDEX=%s/players.json\nExecStopPost=-/usr/bin/rm -f %s/players.json\n' "$projection" "$projection" "$projection" > "$wconf"
printf '[Service]\nEnvironment=SHADOW_ACCOUNT_ORIGIN=http://127.0.0.1:4173 SHADOW_PLAYER_INDEX=%s/players.json SHADOW_ACCOUNT_INSTANCE=%s\n' "$projection" "$website_id" > "$sconf"
printf 'PORT=41961\nHOST=127.0.0.1\n' > "$portenv"
printf '[Service]\nEnvironmentFile=%s\n' "$portenv" > "$testport"
systemctl daemon-reload; systemctl start 01player-community 01player-cms
for attempt in {1..20}; do [[ -f $projection/players.json ]] && break; sleep 1; done
runuser -u 01player-shadow -- test -r "$projection/players.json"
systemctl start 01player-shadow
for port in 4173 41961; do curl -fsS --retry 15 --retry-connrefused --max-time 3 "http://127.0.0.1:$port/api/community/health" >/dev/null; done
[[ $(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:41961/api/player/v1/state) == 401 ]]
# The candidate ran only on the private validation port until this boundary.
systemctl stop 01player-shadow
rm -f "$testport" "$portenv"; systemctl daemon-reload
publication=1
systemctl start 01player-shadow
curl -fsS --retry 15 --retry-connrefused --max-time 3 http://127.0.0.1:4186/api/community/health >/dev/null
rm -f "$gate"; owned_gate=0
rm -rf -- "$verify"
echo 'CUTOVER_OK'
