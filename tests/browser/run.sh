#!/bin/sh
# Run the native browser conformance suite unattended: start the fixture, open
# its URL in a fresh browser profile, and exit with the fixture's status.
#
#   tests/browser/run.sh firefox
#   tests/browser/run.sh chromium        (or google-chrome, chrome)
#   tests/browser/run.sh webkit          (Playwright's WebKit in its official
#                                        image, through podman or docker)
#   tests/browser/run.sh COMMAND [ARG...] (any other launcher; the URL is appended)
#
# A reused profile can serve a cached runtime, so the named browsers always
# start with a new profile under target/, removed afterwards.
set -eu

PLAYWRIGHT_VERSION=1.65.1
PLAYWRIGHT_IMAGE=mcr.microsoft.com/playwright:v$PLAYWRIGHT_VERSION-noble

if [ "$#" -eq 0 ]; then
    echo "usage: $0 firefox | chromium | google-chrome | webkit | COMMAND [ARG...]" >&2
    exit 2
fi

root=$(cd "$(dirname "$0")/../.." && pwd)
mkdir -p "$root/target"
# Under target/ rather than /tmp: a sandboxed (snap) browser cannot read /tmp.
profile=$(mktemp -d "$root/target/browser-profile.XXXXXX")
log=$(mktemp)
suite=
browser=
# Best effort, so the profile and log are always removed and the exit status
# stays the suite's.
cleanup() {
    if [ -n "$browser" ]; then kill "$browser" 2>/dev/null || true; fi
    if [ -n "$suite" ]; then kill "$suite" 2>/dev/null || true; fi
    rm -rf "$profile" "$log" || true
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

cargo run --locked --quiet --manifest-path "$root/Cargo.toml" -p hemx-browser-test >"$log" &
suite=$!

url=
while [ -z "$url" ]; do
    if ! kill -0 "$suite" 2>/dev/null; then
        cat "$log"
        wait "$suite" || exit $?
        echo "browser suite exited before it was ready" >&2
        exit 1
    fi
    sleep 0.2
    url=$(sed -n 's/^{"phase":"ready","url":"\([^"]*\)"}$/\1/p' "$log")
done

name=$1
shift
case "$name" in
firefox)
    firefox --headless --no-remote --profile "$profile" "$url" >/dev/null 2>&1 &
    ;;
chromium | chrome | google-chrome | google-chrome-stable)
    "$name" --headless=new --no-first-run --user-data-dir="$profile" "$url" >/dev/null 2>&1 &
    ;;
webkit)
    # WebKit needs the libraries of the Ubuntu release Playwright builds it
    # for; its image provides them. A fresh container is a fresh profile.
    engine=$(command -v podman || command -v docker)
    "$engine" run --rm --network=host --ipc=host "$PLAYWRIGHT_IMAGE" \
        npx -y "playwright@$PLAYWRIGHT_VERSION" screenshot --browser=webkit \
        --wait-for-timeout=120000 "$url" /tmp/suite.png >/dev/null 2>&1 &
    ;;
*)
    "$name" "$@" "$url" >/dev/null 2>&1 &
    ;;
esac
browser=$!

status=0
wait "$suite" || status=$?
suite=
result=$(grep '^{.*"phase":"result"' "$log" || true)
case "$result" in
*'"success":true'*) echo "browser suite passed ($name)" ;;
*) printf '%s\n' "${result:-no result reported}" | cut -c1-4000 >&2 ;;
esac
exit "$status"
