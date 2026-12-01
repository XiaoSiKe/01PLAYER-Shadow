#!/usr/bin/env bash
set -euo pipefail
: "${SHADOW_DEPLOY_SSH_KEY:?Configure the dedicated Shadow deployment key}"
: "${SHADOW_DEPLOY_HOST:?Configure the Aliyun host}"
: "${GITHUB_SHA:?Missing verified revision}"
[[ "$GITHUB_SHA" =~ ^[a-f0-9]{40}$ ]] || { echo 'Invalid revision' >&2; exit 2; }
[[ "$(git rev-parse HEAD)" == "$GITHUB_SHA" ]] || { echo 'Revision differs from checkout' >&2; exit 2; }
if [[ "${GITHUB_REF:-}" == refs/heads/main ]]; then
  latest=$(git ls-remote origin refs/heads/main | cut -f1)
  [[ "$latest" == "$GITHUB_SHA" ]] || { echo 'Refusing to deploy an outdated main revision' >&2; exit 2; }
fi
release_temp=$(mktemp -d)
trap 'rm -rf -- "$release_temp"' EXIT
umask 077
printf '%s\n' "$SHADOW_DEPLOY_SSH_KEY" > "$release_temp/key"
mkdir "$release_temp/source"
git archive HEAD | tar -x -C "$release_temp/source"
cp -R dist "$release_temp/source/dist"
tar -czf "$release_temp/release.tgz" -C "$release_temp/source" .
ssh -T -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes \
  -o UserKnownHostsFile=deploy/known_hosts -o ConnectTimeout=15 \
  -i "$release_temp/key" "shadow-deploy@$SHADOW_DEPLOY_HOST" "publish $GITHUB_SHA" < "$release_temp/release.tgz"
