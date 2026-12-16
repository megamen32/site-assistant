#!/usr/bin/env bash
# One private runner for the queued trusted main job. Do not install a daemon.
set -euo pipefail
umask 077
root=/srv/agent-scratch/.tmp/expiring
repo=megamen32/site-assistant
owner="site-assistant-ci-$(git rev-parse HEAD)"
test "$(gh repo view --json nameWithOwner -q .nameWithOwner)" = "$repo"
read -r url digest < <(gh api "repos/$repo/actions/runners/downloads" --jq '.[]|select(.os=="linux" and .architecture=="x64")|[.download_url,.sha256_checksum]|@tsv')
dir=$(mktemp -d "$root/sa-ci-XXXXXXXX")
exec 9>"$dir/.cleanup.lock"
flock -n 9
cd "$dir"
echo "$owner" >task
curl -fsSL --retry 2 "$url" -o runner.tgz
echo "$digest  runner.tgz" | sha256sum -c -
tar xzf runner.tgz
export RUNNER_TOOL_CACHE="$dir/toolcache"
export ACTIONS_RUNNER_INPUT_TOKEN
ACTIONS_RUNNER_INPUT_TOKEN=$(gh api --method POST "repos/$repo/actions/runners/registration-token" --jq .token)
./config.sh --unattended --ephemeral --disableupdate --name "${dir##*/}" --url "https://github.com/$repo" --labels site-assistant
unset ACTIONS_RUNNER_INPUT_TOKEN
./run.sh
cd "$root"
flock -u 9
python3 /usr/local/libexec/server100-marker-cleanup.py mark "$dir" --root "$root" --owner "$owner" --hours 24 --reproducible
