#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
config="$HOME/.config/site-assistant"
data="$HOME/.local/share/site-assistant"
units="$HOME/.config/systemd/user"
mkdir -p "$config" "$data" "$units"
if [[ ! -e "$config/service.env" ]]; then
  : "${SITE_ORIGIN:?Set SITE_ORIGIN to the public origin without a trailing slash}"
  [[ "$SITE_ORIGIN" =~ ^https?://[[:alnum:].:-]+$ ]] || exit 1
  {
    echo "SITE_ORIGIN=$SITE_ORIGIN"
    echo 'LISTEN=127.0.0.1:37878'
    echo 'DB_PATH=site.sqlite'
    echo "ADMIN_TOKEN=$(openssl rand -hex 32)"
  } >"$config/service.env"
fi
install -m700 target/release/site-assistant "$data/site-assistant.next"
mv "$data/site-assistant.next" "$data/site-assistant"
install -m600 deploy/site-assistant.service "$units/"
export XDG_RUNTIME_DIR=${XDG_RUNTIME_DIR:-/run/user/$(id -u)}
systemctl --user daemon-reload
systemctl --user enable site-assistant.service
systemctl --user restart site-assistant.service
curl --silent --show-error --fail --retry 5 --retry-connrefused http://127.0.0.1:37878/health
