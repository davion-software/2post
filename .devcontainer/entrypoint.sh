#!/bin/sh
set -eu

# Compose por CLI también debe funcionar con usuarios de Linux distintos de UID 1000.
workspace_uid=$(stat -c %u /workspace)
workspace_gid=$(stat -c %g /workspace)
if [ "$workspace_uid" != 0 ] && { [ "$workspace_uid" != "$(id -u node)" ] || [ "$workspace_gid" != "$(id -g node)" ]; }; then
  groupmod -o -g "$workspace_gid" node
  usermod -u "$workspace_uid" -g node node
  chown -R node:node /home/node
fi

# Estos destinos son volúmenes de herramientas, no el código montado del host.
for directory in /workspace/node_modules /workspace/dist /home/node/.local/share/pnpm/store; do
  mkdir -p "$directory"
  if [ "$(stat -c %u "$directory")" != "$(id -u node)" ]; then
    chown -R node:node "$directory"
  fi
done

exec gosu node "$@"
