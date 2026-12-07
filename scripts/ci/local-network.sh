#!/usr/bin/env bash
# `start` boots the local Stellar network in the background, so the steps up to
# `wait` run while it boots; `wait` returns once its RPC and friendbot answer.
set -eu

# Pinned by digest: "latest" moves with every protocol build.
IMAGE=docker.io/stellar/quickstart:v687-b1580.1-latest@sha256:7711899e9942c60316ebacf8ab901be15bed7a5a31705d847b55375ff3bc8356
# The image's own default can be a protocol its RPC cannot simulate.
PROTOCOL_VERSION=30
logs=${RUNNER_TEMP:?set RUNNER_TEMP to a directory for the start log}

case "${1:-}" in
start)
	# The exit file lets `wait` fail at once when the pull or start fails.
	(
		trap '' HUP
		status=0
		docker run -d --name stellar -p 8000:8000 \
			-e ENABLE_LOGS=true -e ENABLE=core,rpc -e NETWORK=local \
			-e PROTOCOL_VERSION="$PROTOCOL_VERSION" "$IMAGE" || status=$?
		echo "$status" >"$logs/quickstart.exit"
	) >"$logs/quickstart.log" 2>&1 &
	;;
wait)
	fail() {
		echo "$1"
		cat "$logs/quickstart.log"
		docker logs stellar || true
		exit 1
	}
	while [ "$SECONDS" -lt 600 ]; do
		EXIT=$(cat "$logs/quickstart.exit" 2>/dev/null || true)
		if [ -n "$EXIT" ] && [ "$EXIT" != 0 ]; then
			fail "docker run failed with exit code $EXIT."
		fi
		case "$(docker inspect -f '{{.State.Status}}' stellar 2>/dev/null || true)" in
		exited | dead) fail "The local network container stopped." ;;
		esac
		if curl --no-progress-meter --max-time 5 -X POST -H 'Content-Type: application/json' \
			-d '{"jsonrpc": "2.0", "id": 1, "method": "getHealth"}' \
			http://localhost:8000/rpc 2>/dev/null | grep -q healthy &&
			curl --no-progress-meter --max-time 5 http://localhost:8000/friendbot 2>/dev/null |
			grep -q '"invalid_field": "addr"'; then
			exit 0
		fi
		sleep 2
	done
	fail "The local network did not start in 10 minutes."
	;;
*)
	echo "usage: $0 start|wait" >&2
	exit 2
	;;
esac
