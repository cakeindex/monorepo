#!/usr/bin/env bash

set -euo pipefail

dev_ports="${CAKE_DEV_PORTS:-15000 3100}"

if ! command -v lsof >/dev/null 2>&1; then
  echo "Cannot clear CAKE dev ports because lsof is not installed." >&2
  exit 1
fi

for port in ${dev_ports}; do
  case "${port}" in
    *[!0-9]* | "")
      echo "Invalid port in CAKE_DEV_PORTS: ${port}" >&2
      exit 1
      ;;
  esac

  if [ "${port}" -lt 1 ] || [ "${port}" -gt 65535 ]; then
    echo "Port is outside the valid range: ${port}" >&2
    exit 1
  fi
done

for port in ${dev_ports}; do
  listener_pids="$(lsof -nP -tiTCP:"${port}" -sTCP:LISTEN 2>/dev/null || true)"
  if [ -z "${listener_pids}" ]; then
    continue
  fi

  echo "Stopping CAKE dev listener(s) on port ${port}: ${listener_pids//$'\n'/ }"
  # Intentional word splitting: kill accepts every newline-delimited PID from lsof.
  # shellcheck disable=SC2086
  kill -TERM ${listener_pids}

  attempt=0
  while lsof -nP -tiTCP:"${port}" -sTCP:LISTEN >/dev/null 2>&1; do
    if [ "${attempt}" -ge 20 ]; then
      break
    fi
    sleep 0.1
    attempt=$((attempt + 1))
  done

  remaining_pids="$(lsof -nP -tiTCP:"${port}" -sTCP:LISTEN 2>/dev/null || true)"
  if [ -n "${remaining_pids}" ]; then
    echo "Force-stopping listener(s) still on port ${port}: ${remaining_pids//$'\n'/ }"
    # Intentional word splitting for the same reason as the graceful signal.
    # shellcheck disable=SC2086
    kill -KILL ${remaining_pids}
  fi
done

echo "CAKE dev ports are clear: ${dev_ports}"
