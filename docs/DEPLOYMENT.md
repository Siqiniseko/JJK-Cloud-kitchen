# Deployment: Podman, Caddy (HTTPS) and GitHub Actions

The app runs as two containers:

- **app**: the Node.js server (built from `Dockerfile`), not reachable from outside.
- **caddy**: Caddy in front of it. It gets and renews HTTPS certificates automatically and adds security headers.

Data stays in Supabase (PostgreSQL), so containers can be replaced at any time without losing anything.

```
Browser ──HTTPS──> Caddy :443 ──> app :3000 ──> Supabase (PostgreSQL + Storage)
```

## Branches and pipeline

```
feature branch ──PR──> develop ──(CI passes)──> staging deploy (self-hosted runner)
                          └──PR──> main (release)
```

| Workflow | When | What it does | Runs on |
|----------|------|--------------|---------|
| `.github/workflows/ci.yml` | Every pull request into `develop` or `main`, and every push to `main` | Secret scan, lint, tests, build, then builds the container with Podman and checks it starts and answers `/api/health` | GitHub-hosted (`ubuntu-latest`) |
| `.github/workflows/deploy-staging.yml` | Every push/merge to `develop` (or **Run workflow** by hand) | Runs CI again, then on the staging server: writes `.env` from GitHub Secrets, builds, starts with `podman compose`, checks `https://<site>/api/health`, deletes `.env` | Self-hosted runner labelled `staging` |
| `.github/workflows/sync-develop.yml` | Every push to `main` (Cloud-Kitchens only) | Fast-forwards `develop` to `main` (never a force push) and starts **Deploy to staging**, so staging gets every commit with no laptop involved. If `develop` has commits that are not on `main`, it pushes nothing and fails with a list of them. | GitHub-hosted (`ubuntu-latest`) |

Pull requests never run on the self-hosted runner, so code from a pull request cannot reach the staging server
before someone merges it.

### Recommended branch protection (repo admin)

Settings → Branches → add a rule for `develop` (and `main`):

- Require a pull request before merging.
- Require status checks to pass: **Lint, tests and build** and **Container builds and starts (Podman)**.
- For `develop`, let **GitHub Actions** bypass the pull-request rule, or the main-to-develop sync cannot push.

The sync also needs Settings → Actions → General → Workflow permissions set to **Read and write permissions**.
Without it, the **Sync develop with main** run fails with "Permission denied" and nothing else changes.

## Run it locally with Podman

Needs Podman 4+ and `podman-compose` (`pip install podman-compose`, or your package manager).

```sh
cp .env.example .env          # then fill in the values
podman compose -f deploy/compose.yaml --env-file .env up -d --build
```

- Open https://localhost. Caddy uses its own local certificate, so the browser warns until you trust it
  (`podman compose -f deploy/compose.yaml exec caddy caddy trust` prints how).
- Rootless Podman cannot use ports below 1024 by default. Either set `HTTP_PORT=8080` and `HTTPS_PORT=8443`
  in `.env` and open https://localhost:8443, or allow low ports once:
  `sudo sysctl net.ipv4.ip_unprivileged_port_start=80`.
- Stop: `podman compose -f deploy/compose.yaml down` (certificates are kept in the `caddy_data` volume).

## Staging server: one-time setup (JJKhozatech)

**Quick way:** copy [`scripts/setup-staging-runner.sh`](../scripts/setup-staging-runner.sh) to the server and run
`bash setup-staging-runner.sh` as the deploy user (not root). It does steps 1, 3 and 4 below: installs Podman and
`podman-compose`, allows ports 80/443, turns on linger and Podman's restart-after-reboot service, opens the firewall, downloads the runner (checked against
GitHub's checksum), asks for the runner token without showing it, registers the runner with the `staging` label and
starts it as a service. Running it again skips what is already done. You still do step 2 (DNS) and the GitHub settings.

Or by hand:

1. **Server**: Linux with Podman 4+, `podman-compose`, `curl` and `git`. Open ports 80 and 443 in the firewall.
2. **Domain**: point a DNS `A` record (e.g. `staging.jjkhozatech.co.za`) at the server's public IP.
   Caddy needs ports 80/443 reachable from the internet to get the Let's Encrypt certificate.
3. **Rootless Podman** (recommended): create a user for the runner, e.g. `jjk-deploy`, then
   - `sudo sysctl -w net.ipv4.ip_unprivileged_port_start=80` (and add it to `/etc/sysctl.d/` to keep it),
   - `sudo loginctl enable-linger jjk-deploy` so the containers keep running after logout and reboot.
   - as that user: `systemctl --user enable --now podman-restart.service`. Rootless Podman has no daemon; this
     service starts the containers (`restart: always` in `deploy/compose.yaml`) again after a reboot.
4. **Register the runner** as that user. In GitHub: repo → Settings → Actions → Runners → **New self-hosted runner**
   (Linux). Follow GitHub's download steps, then configure it with the `staging` label:
   ```sh
   ./config.sh --url https://github.com/<owner>/<repo> --token <RUNNER_TOKEN> --labels staging --name jjk-staging
   sudo ./svc.sh install jjk-deploy && sudo ./svc.sh start
   ```
   The runner token is only typed on the server. It never goes into the repo, a chat or a ticket.
5. **GitHub environment**: repo → Settings → Environments → **New environment** `staging`.
   Optionally add required reviewers so a person approves each deploy. Then add the settings below.

## Settings for staging (GitHub Secrets and Variables)

Add these under Settings → Environments → **staging**. Secrets are encrypted and hidden in logs; variables are
for values that are not sensitive. Nothing here is ever written into the repo.

No admin rights? Collaborators can add the same names under Settings → Secrets and variables → **Actions**
(repository secrets and variables). The deploy reads those too; a value in the **staging** environment wins if both exist.
Registering the runner and creating the environment still need a repository or organisation admin.

**Secrets**

| Name | Required | Value |
|------|----------|-------|
| `SUPABASE_URL` | yes | `https://<project-ref>.supabase.co` |
| `SUPABASE_SERVICE_ROLE_KEY` | yes | Supabase → Project Settings → API → service_role key |
| `JWT_SECRET` | yes | 32+ random characters, e.g. `openssl rand -hex 32` |
| `OPS_EMAIL`, `OPS_PASSWORD` | yes (first deploy) | First Central Operations Manager login |
| `GMAIL_USER`, `GMAIL_APP_PASSWORD` | for email codes | Gmail address + Google app password |
| `RESEND_API_KEY` | optional | Instead of Gmail, once there is a verified domain |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` | optional | SMS codes |
| `FIREBASE_API_KEY` | for Google/Apple sign-in | Firebase console → Project settings → Your apps |

**Variables**

| Name | Required | Value |
|------|----------|-------|
| `SITE_ADDRESS` | yes | The staging domain, e.g. `staging.jjkhozatech.co.za` |
| `HTTP_PORT`, `HTTPS_PORT` | no | Default `80` / `443` |
| `OPS_NAME`, `OPS_PHONE`, `MAIL_FROM_NAME`, `MAIL_FROM` | no | Display values |
| `TWILIO_FROM_NUMBER` | with Twilio | Sending number |
| `FIREBASE_AUTH_DOMAIN`, `FIREBASE_PROJECT_ID`, `FIREBASE_APP_ID`, `FIREBASE_STORAGE_BUCKET`, `FIREBASE_MESSAGING_SENDER_ID`, `FIREBASE_FIRESTORE_DATABASE_ID` | with Google/Apple sign-in | From the Firebase web app settings |

With the GitHub CLI, an admin can set them without the value appearing in shell history:
`gh secret set JWT_SECRET --env staging` (it asks for the value).

## Deploying

- Push or merge into `main`: **Sync develop with main** updates `develop` and starts **Deploy to staging**.
- Merge a pull request into `develop`: the **Deploy to staging** workflow runs automatically.
- Or GitHub → Actions → **Deploy to staging** → **Run workflow**.
- Watch progress in the Actions tab; the last step prints the staging URL once `/api/health` answers over HTTPS.
- Roll back: revert the commit on `develop` (a new deploy runs), or on the server
  `IMAGE_TAG=<older commit sha> podman compose -f deploy/compose.yaml --env-file .env up -d` while images are kept (7 days).

## Security notes

- `.env`, `.env.*` and `firebase-applet-config.json` are git-ignored; `.env.example` lists every setting with empty values.
- `npm run check:secrets` (run in CI) fails the build if a key, token, private key or filled-in password is committed.
- On staging, `.env` is created only during the deploy (readable only by the runner user) and deleted afterwards.
- The app container runs as a non-root user with a read-only filesystem and is reachable only through Caddy.
- Older commits still contain the Firebase web API key from `firebase-applet-config.json`. Firebase web keys are
  public by design (browsers receive them), but restrict it: Google Cloud console → APIs & Services → Credentials →
  that key → **Application restrictions: Websites**, allowing only your domains.
