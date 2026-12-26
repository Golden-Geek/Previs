#!/usr/bin/env bash
set -euo pipefail

package=$(realpath "$1")
image=$2
output=$3
archive=$(realpath "$MAPGYVER_TEST_PREVIS_ARCHIVE")
node=$(realpath "$(command -v node)")
checkout=$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)
mkdir -p "$output"
output=$(realpath "$output")

docker run --rm -i \
    -v "$package:/tmp/mapgyver.deb:ro" \
    -v "$archive:/tmp/Previs.golden-extension:ro" \
    -v "$node:/usr/local/bin/node:ro" \
    -v "$checkout:/workspace:ro" \
    -v "$output:/evidence" \
    "$image" bash -se <<'CONTAINER'
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
package=/tmp/mapgyver.deb
architecture=$(dpkg-deb -f "$package" Architecture)
if [[ $architecture != "$(dpkg --print-architecture)" ]]; then
    test "$architecture" = armhf
    dpkg --add-architecture armhf
fi

apt_options=(-o Acquire::Retries=2 -o Acquire::http::Timeout=30 -o Acquire::https::Timeout=30)
apt-get "${apt_options[@]}" -o APT::Update::Error-Mode=any update -qq
apt-get "${apt_options[@]}" install -y --no-install-recommends \
    "$package" "mesa-vulkan-drivers:$architecture" ffmpeg xvfb xauth dbus-daemon at-spi2-core

# Give the renderer an ordinary user and keep projects and graphics caches on
# the container filesystem. The runner receives only the test evidence.
useradd --create-home previs-qa
qa=$(mktemp -d)
chown previs-qa "$qa"
mkdir "$qa/runtime"
chown previs-qa "$qa/runtime"
chmod 700 "$qa/runtime"
export MAPGYVER_TEST_BINARY=/usr/bin/mapgyver2
export MAPGYVER_TEST_PREVIS_ARCHIVE=/tmp/Previs.golden-extension
export XDG_RUNTIME_DIR="$qa/runtime"
cd /workspace
status=0
headless_display=()
if [[ $architecture != "$(dpkg --print-architecture)" ]]; then
    # Provide an X connection for software OpenGL without hiding Vulkan.
    # This exercises the same adapter selection as a regular installation.
    export LP_NUM_THREADS=2
    export MAPGYVER_TEST_PREVIEW_TIMEOUT_MS=90000
    export MAPGYVER_TEST_RECORDER_PROGRESS_TIMEOUT_MS=180000
    export MAPGYVER_TEST_RECORDER_WATCHDOG_MS=5400000
    headless_display=(xvfb-run -a)
    # Keep separate headless evidence even when the emulated WebKit shell fails
    # to connect. Both checks are required for an installed pass.
    runuser -u previs-qa -- "${headless_display[@]}" node extensions/previs/tests/portable.mjs "$qa/headless" || status=$?
    export MAPGYVER_NATIVE_DESKTOP_TIMEOUT_MS=120000
fi
runuser -u previs-qa -- env GDK_BACKEND=x11 WEBKIT_DISABLE_DMABUF_RENDERER=1 \
    xvfb-run -a dbus-run-session -- node extensions/previs/tests/portable.mjs "$qa/playback" --desktop || status=$?
if [[ $status == 0 ]]; then
    runuser -u previs-qa -- "${headless_display[@]}" node extensions/previs/tests/recorder.mjs "$qa/recorder" --headless --smoke || status=$?
fi
for directory in headless playback recorder; do
    if [[ -d "$qa/$directory" ]]; then
        cp -a "$qa/$directory" "/evidence/$directory"
        chown -R "$(stat -c '%u:%g' /evidence)" "/evidence/$directory"
    fi
done
exit "$status"
CONTAINER
