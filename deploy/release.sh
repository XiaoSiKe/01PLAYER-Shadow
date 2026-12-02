#!/usr/bin/env bash
# Installed by the administrator; a forced SSH command accepts only a release archive.
set -euo pipefail
[[ "${1:-}" =~ ^publish\ ([a-f0-9]{40})$ ]] || { echo 'Expected publish <40-character SHA>' >&2; exit 2; }
revision=${BASH_REMATCH[1]}
base=/opt/01player-shadow
node=/opt/node-v24.16.0-linux-x64/bin/node
export PATH=/opt/node-v24.16.0-linux-x64/bin:/usr/sbin:/usr/bin:/sbin:/bin
exec 9>/run/lock/01player-shadow-release.lock
flock -n 9 || { echo 'A Shadow release is already running' >&2; exit 1; }
stage=$(mktemp -d "$base/releases/.incoming.XXXXXXXX")
archive=$(mktemp)
trap 'rm -f -- "$archive"; if [[ -n "$stage" ]]; then rm -rf -- "$stage"; fi' EXIT
head -c 67108865 > "$archive"
[[ $(stat -c %s "$archive") -le 67108864 ]] || { echo 'Release archive exceeds 64 MiB' >&2; exit 1; }
python3 - "$archive" "$stage" <<'PY'
import os, pathlib, shutil, sys, tarfile
with tarfile.open(sys.argv[1], 'r:gz') as archive:
    members = archive.getmembers()
    if len(members) > 10000 or sum(m.size for m in members) > 268435456:
        raise ValueError('Release is too large')
    seen = set()
    for member in members:
        path = pathlib.PurePosixPath(member.name)
        if path.is_absolute() or '..' in path.parts or set(path.parts) & {'.git', '.local', 'node_modules', 'private', '.private'}:
            raise ValueError('Unsafe archive path')
        if not member.isfile() and not member.isdir():
            raise ValueError('Only regular files and directories are accepted')
        if path == pathlib.PurePosixPath('.'):
            if member.isdir(): continue
            raise ValueError('Invalid root entry')
        if str(path) in seen: raise ValueError('Duplicate archive path')
        seen.add(str(path))
        target = pathlib.Path(sys.argv[2]).joinpath(*path.parts)
        if member.isdir():
            target.mkdir(parents=True, exist_ok=True)
        else:
            target.parent.mkdir(parents=True, exist_ok=True)
            with archive.extractfile(member) as source, target.open('xb') as dest:
                shutil.copyfileobj(source, dest)
            target.chmod(0o755 if member.mode & 0o111 else 0o644)
PY
for required in package.json package-lock.json dist/index.html server/start.mjs server/maintenance.mjs server/voice/install.py; do
  [[ -f "$stage/$required" ]] || { echo "Missing $required" >&2; exit 1; }
done
function healthy() {
  systemctl is-active --quiet 01player-shadow && \
    curl --fail --silent --max-time 2 http://127.0.0.1:4186/api/community/health > /dev/null && \
    curl --fail --silent --max-time 2 http://127.0.0.1:4186/player/ > /dev/null
}
function verified() {
  healthy && runuser -u 01player-shadow -- "$node" --input-type=module -e '
    import { readFileSync } from "node:fs";
    import { pathToFileURL } from "node:url";
    const release = process.argv[1];
    const { verifyDeployment } = await import(pathToFileURL(release + "/deploy/smoke.mjs"));
    await verifyDeployment("http://127.0.0.1:4186", readFileSync(release + "/dist/index.html", "utf8"));
  ' "$base/current"
}
previous=$(readlink -f "$base/current" || true)
destination="$base/releases/$revision"
if [[ -e "$destination" ]]; then
  if [[ "$previous" == "$destination" ]] && verified; then
    echo "Shadow already deployed and healthy: $revision"
    exit 0
  fi
  echo 'Revision already installed but is not the healthy current release' >&2
  exit 1
fi
chown -R 01player-shadow:01player-shadow "$stage"
runuser -u 01player-shadow -- bash -c 'cd "$1"; npm ci --omit=dev --ignore-scripts --no-audit --no-fund' -- "$stage"
# Check the staged worker before its first startup can migrate the live database.
systemd-run --quiet --wait --pipe --collect --property=User=01player-shadow --property=Group=01player-shadow \
  --property=ProtectHome=yes --property=ProtectSystem=strict --property=NoNewPrivileges=yes \
  --property=EnvironmentFile=-/etc/01player-shadow/environment --setenv=PLAYER_ASR_HOME=/var/lib/01player-shadow/asr \
  /usr/bin/python3 -B "$stage/server/voice/install.py" --check
if [[ -n "$previous" && -f "$previous/server/maintenance.mjs" ]]; then
  runuser -u 01player-shadow -- env PLAYER_DATA_DIR=/var/lib/01player-shadow/personal \
    "$node" "$previous/server/maintenance.mjs" backup
fi
printf '%s\n' "$revision" > "$stage/REVISION"
mv -- "$stage" "$destination"
stage=''
python3 /usr/local/lib/01player-shadow/release-state.py "$base" cache "$destination"
ln -s "$destination" "$base/.next"
mv -Tf "$base/.next" "$base/current"
systemctl restart 01player-shadow || true
for attempt in {1..60}; do
  if verified; then
    echo "Shadow deployed: $revision"
    python3 /usr/local/lib/01player-shadow/release-state.py "$base" prune "${previous:-$destination}"
    exit 0
  fi
  sleep 1
done
echo 'Shadow health check failed; restoring the previous code release' >&2
if [[ -n "$previous" && -d "$previous" ]]; then
  ln -s "$previous" "$base/.next"
  mv -Tf "$base/.next" "$base/current"
  systemctl restart 01player-shadow
else
  systemctl stop 01player-shadow
  rm -f -- "$base/current"
fi
exit 1
