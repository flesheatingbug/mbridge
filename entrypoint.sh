#!/bin/sh
# Starts as root only to hand /config to PUID:PGID, then drops to that user.
set -e
PUID="${PUID:-1000}"
PGID="${PGID:-1000}"
if [ "$(id -u)" = 0 ]; then
  if [ "$PUID" = 0 ]; then
    echo "PUID can't be 0: the browser mustn't run as root." >&2
    exit 1
  fi
  mkdir -p /config /tmp/.X11-unix
  chmod 1777 /tmp/.X11-unix
  if [ "$(stat -c %u:%g /config)" != "$PUID:$PGID" ]; then chown -R "$PUID:$PGID" /config; fi
  exec setpriv --reuid="$PUID" --regid="$PGID" --clear-groups sh "$0"
fi
# Docker's default rules block Chromium's own sandbox, so the container is the boundary.
export CHROMIUM_ARGS="--no-sandbox --disable-dev-shm-usage ${CHROMIUM_ARGS:-}"
# Chromium runs in a real window on a virtual screen.
exec xvfb-run -a -s "-screen 0 1280x800x24 -nolisten tcp" node /app/server/index.js
