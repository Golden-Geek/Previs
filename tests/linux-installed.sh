#!/usr/bin/env bash
set -euo pipefail

package=$(realpath "$1")
image=$2
output=$3
node=$(realpath "$(command -v node)")
checkout=$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)
mkdir -p "$output"
output=$(realpath "$output")

docker run --rm -i \
    -v "$package:/tmp/mapgyver.deb:ro" \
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
    "$package" "mesa-vulkan-drivers:$architecture" ffmpeg xvfb xauth dbus-daemon

# Give the renderer an ordinary user and keep projects and graphics caches on
# the container filesystem. The runner receives only the test evidence.
useradd --create-home previs-qa
qa=$(mktemp -d)
chown previs-qa "$qa"
mkdir "$qa/runtime"
chown previs-qa "$qa/runtime"
chmod 700 "$qa/runtime"
export MAPGYVER_TEST_BINARY=/usr/bin/mapgyver2
export XDG_RUNTIME_DIR="$qa/runtime"
cd /workspace
status=0
runuser -u previs-qa -- env GDK_BACKEND=x11 WEBKIT_DISABLE_DMABUF_RENDERER=1 \
    xvfb-run -a dbus-run-session -- node extensions/previs/tests/portable.mjs "$qa/playback" --desktop || status=$?
if [[ $status == 0 ]]; then
    runuser -u previs-qa -- node extensions/previs/tests/recorder.mjs "$qa/recorder" --headless --smoke || status=$?
fi
for directory in playback recorder; do
    if [[ -d "$qa/$directory" ]]; then
        cp -a "$qa/$directory" "/evidence/$directory"
        chown -R "$(stat -c '%u:%g' /evidence)" "/evidence/$directory"
    fi
done
exit "$status"
CONTAINER
