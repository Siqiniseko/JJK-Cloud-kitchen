#!/usr/bin/env bash
# One-time setup of the JJKhozatech staging server: Podman + the GitHub Actions runner.
#
# Run it ON THE STAGING SERVER (Linux), as the user that will run the deploys (not root):
#
#   curl -fsSLO https://raw.githubusercontent.com/jjkhozatech/Cloud-Kitchens/main/scripts/setup-staging-runner.sh
#   bash setup-staging-runner.sh
#
# (Cloud-Kitchens is private: if that download is refused, copy this file to the server another way.)
#
# It asks for the runner token from GitHub (repo -> Settings -> Actions -> Runners -> New self-hosted runner).
# The token is typed here, on the server, and is never shown, saved or sent anywhere except to GitHub.
# Never paste it into a chat, a ticket or the repo. It expires about an hour after it is created.
#
# Safe to run again: steps that are already done are skipped.
#
# Optional settings (environment variables):
#   REPO_URL        default https://github.com/jjkhozatech/Cloud-Kitchens
#   RUNNER_DIR      default ~/actions-runner-cloud-kitchens
#   RUNNER_NAME     default <hostname>-staging
#   RUNNER_VERSION  e.g. 2.329.0 (default: the latest release)
#   RUNNER_SHA256   the checksum GitHub's "New self-hosted runner" page shows, if the script cannot look it up

set -euo pipefail

REPO_URL="${REPO_URL:-https://github.com/jjkhozatech/Cloud-Kitchens}"
RUNNER_DIR="${RUNNER_DIR:-$HOME/actions-runner-cloud-kitchens}"
RUNNER_NAME="${RUNNER_NAME:-$(hostname -s)-staging}"
RUNNER_LABELS="staging"

step() { printf '\n\033[1;32m==> %s\033[0m\n' "$1"; }
note() { printf '    %s\n' "$1"; }
fail() { printf '\n\033[1;31mStopped: %s\033[0m\n' "$1" >&2; exit 1; }

# ------------------------------------------------------------------ checks
[ "$(uname -s)" = "Linux" ] || fail "this must run on the Linux staging server."
[ "$(id -u)" -ne 0 ] || fail "run it as the deploy user, not as root (it uses sudo where needed)."
command -v sudo >/dev/null || fail "sudo is needed."
case "$(uname -m)" in
  x86_64|amd64) ARCH=x64 ;;
  aarch64|arm64) ARCH=arm64 ;;
  *) fail "unsupported CPU type $(uname -m)." ;;
esac
DEPLOY_USER="$(id -un)"
echo "Setting up the staging runner for $REPO_URL as user '$DEPLOY_USER'."
sudo -v

# ------------------------------------------------------------------ 1. packages
step "1/6 Podman, podman-compose, curl, git"
if command -v apt-get >/dev/null; then
  sudo apt-get update -qq
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq podman podman-compose curl git tar ca-certificates
elif command -v dnf >/dev/null; then
  sudo dnf install -y -q podman podman-compose curl git tar ca-certificates
else
  fail "no apt-get or dnf found. Install podman, podman-compose, curl, git and tar yourself, then run this again."
fi
podman --version
podman compose version >/dev/null 2>&1 || fail "'podman compose' does not work. Check that podman-compose is installed."
note "podman compose works."

# ------------------------------------------------------------------ 2. ports 80/443 for rootless Podman
step "2/6 Allow the deploy user's containers to use ports 80 and 443"
echo 'net.ipv4.ip_unprivileged_port_start=80' | sudo tee /etc/sysctl.d/90-jjk-unprivileged-ports.conf >/dev/null
sudo sysctl -q --system
note "ip_unprivileged_port_start = $(sysctl -n net.ipv4.ip_unprivileged_port_start)"

# ------------------------------------------------------------------ 3. keep containers running
step "3/6 Keep containers running after logout and reboot"
sudo loginctl enable-linger "$DEPLOY_USER"
note "linger is on for $DEPLOY_USER."
# Rootless Podman has no daemon: this user service starts the containers again after a reboot.
if systemctl --user enable --now podman-restart.service >/dev/null 2>&1; then
  note "podman-restart is on: staging comes back by itself after a reboot."
else
  note "Could not turn on podman-restart. After a reboot, run: systemctl --user enable --now podman-restart.service"
fi

# ------------------------------------------------------------------ 4. firewall
step "4/6 Firewall: open 80 and 443"
if command -v ufw >/dev/null && sudo ufw status | grep -q "Status: active"; then
  sudo ufw allow 80/tcp >/dev/null && sudo ufw allow 443/tcp >/dev/null && sudo ufw allow 443/udp >/dev/null
  note "ufw: 80 and 443 allowed."
elif command -v firewall-cmd >/dev/null && sudo firewall-cmd --state >/dev/null 2>&1; then
  sudo firewall-cmd -q --permanent --add-service=http --add-service=https && sudo firewall-cmd -q --reload
  note "firewalld: http and https allowed."
else
  note "No active ufw/firewalld found. If your cloud provider has a firewall (security group), open 80 and 443 there."
fi

# ------------------------------------------------------------------ 5. download the runner
step "5/6 GitHub Actions runner"
mkdir -p "$RUNNER_DIR"
cd "$RUNNER_DIR"
if [ -x ./config.sh ]; then
  note "Already downloaded in $RUNNER_DIR."
else
  if [ -z "${RUNNER_VERSION:-}" ]; then
    # The "latest" page redirects to .../tag/vX.Y.Z; no API call needed.
    RUNNER_VERSION="$(curl -fsSI https://github.com/actions/runner/releases/latest | tr -d '\r' \
      | sed -n 's#^[Ll]ocation: .*/tag/v\(.*\)$#\1#p' | tail -1)"
    [ -n "$RUNNER_VERSION" ] || fail "could not find the latest runner version. Set RUNNER_VERSION=x.y.z and run again."
  fi
  TARBALL="actions-runner-linux-${ARCH}-${RUNNER_VERSION}.tar.gz"
  note "Downloading runner $RUNNER_VERSION ($ARCH)."
  # -C - continues a download that stopped part-way; the speed limit gives up on a stalled one so a rerun can resume it.
  curl -fSL --retry 5 --retry-delay 5 --speed-limit 1024 --speed-time 60 -C - -o "$TARBALL" \
    "https://github.com/actions/runner/releases/download/v${RUNNER_VERSION}/${TARBALL}" \
    || fail "the runner download stopped. Run this script again; it continues where it left off."

  # Check the download against the checksum GitHub publishes with the release.
  if [ -z "${RUNNER_SHA256:-}" ]; then
    RUNNER_SHA256="$(curl -fsSL "https://api.github.com/repos/actions/runner/releases/tags/v${RUNNER_VERSION}" 2>/dev/null \
      | grep -o "BEGIN SHA linux-${ARCH} -->[0-9a-f]\{64\}" | grep -o '[0-9a-f]\{64\}' | head -1 || true)"
  fi
  [ -n "$RUNNER_SHA256" ] || { rm -f "$TARBALL"; fail "could not look up the runner checksum. Copy the SHA-256 from GitHub's 'New self-hosted runner' page and run again with RUNNER_SHA256=<value>."; }
  echo "${RUNNER_SHA256}  ${TARBALL}" | sha256sum -c --quiet - || { rm -f "$TARBALL"; fail "the runner download does not match GitHub's checksum. Nothing was installed."; }
  note "Checksum OK."
  tar xzf "$TARBALL" && rm -f "$TARBALL"
  sudo ./bin/installdependencies.sh >/dev/null || note "The runner's dependency installer did not finish; if the runner fails to start, install libicu for your Linux version."
fi

# Rootless Podman inside the runner service needs the user's runtime folder.
# (This is the runner's own settings file, not the app's .env.)
grep -q '^XDG_RUNTIME_DIR=' .env 2>/dev/null || echo "XDG_RUNTIME_DIR=/run/user/$(id -u)" >> .env

# ------------------------------------------------------------------ 6. register and start
step "6/6 Register the runner with GitHub and start it"
if [ -f .runner ]; then
  note "Already registered (remove it with ./config.sh remove if you need to start over)."
else
  echo "Paste the runner token from GitHub (Settings -> Actions -> Runners -> New self-hosted runner)."
  echo "It is the value after --token in GitHub's ./config.sh command. Nothing is shown while you paste."
  IFS= read -rs -p "Runner token: " RUNNER_TOKEN; echo
  [ -n "$RUNNER_TOKEN" ] || fail "no token entered."
  ./config.sh --unattended --url "$REPO_URL" --token "$RUNNER_TOKEN" \
    --name "$RUNNER_NAME" --labels "$RUNNER_LABELS" --work _work --replace
  unset RUNNER_TOKEN
fi

if sudo ./svc.sh status 2>/dev/null | grep -q "active (running)"; then
  note "The runner service is already running."
else
  sudo ./svc.sh install "$DEPLOY_USER" >/dev/null 2>&1 || true
  sudo ./svc.sh start
fi
sudo ./svc.sh status | grep -m1 -E "Active:" || true

cat <<EOF

Done. On GitHub, Settings -> Actions -> Runners should now show "$RUNNER_NAME" as Idle (green).

Next:
  - Make sure these exist in GitHub (Settings -> Secrets and variables -> Actions):
      Secrets:   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, JWT_SECRET
      Variable:  SITE_ADDRESS  (your staging domain, e.g. staging.example.co.za)
  - Point the domain's DNS A record at this server's public IP.
  - The waiting "Deploy to staging" run starts by itself. If none is waiting:
      Actions -> Deploy to staging -> Run workflow -> develop.
  - Logs of the runner:  journalctl -u "actions.runner.*" -f
EOF
