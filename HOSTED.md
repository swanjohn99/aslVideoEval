# Hosted mode: website and reusable clips on a server

Hosted mode is separate from the original local installation. The remote Python process serves the website and a private reusable recording library. The teacher uses desktop Chrome or Edge over HTTPS and does not install Python or FFmpeg on their computer. Student videos, review timestamps and notes, private recordings, and completed MP4s stay in the selected local folder.

## Start the remote service

Use Python 3.10 or newer on the **server**. Give `--data` a persistent, backed-up directory, set a strong password, and configure an HTTPS reverse proxy for the public origin:

```sh
export ASL_HOSTED_PASSWORD='use-a-long-unique-password'
python -m asl_review.server --hosted --data /srv/still-data --port 8765 --public-origin https://review.example.org
```

By default the hosted Python process binds to `127.0.0.1:8765`. Point the reverse proxy at that port, publish only HTTPS, and forward requests including `Authorization`, `Origin`, `Range`, and request bodies. Configure its upload limit and timeout for library videos up to 2 GB. Back up `/srv/still-data/hosted-library/catalog.json` and `/srv/still-data/hosted-library/media/` together. Static pages and all hosted API routes require HTTP Basic authentication as teacher; the browser prompts for the configured password. The server accepts writes only when `Origin` exactly matches `--public-origin`. Loopback HTTP origins are accepted only for local testing. Do not expose the loopback Python port directly to other machines.

Hosted mode offers `/api/health`, `/api/hosted/library`, `/api/hosted/media`, and `/api/hosted/media/<asset-id>` plus static website files. Its legacy student import, workspace, tracking, filesystem browse, and export routes are unavailable. Uploaded reusable media versions are immutable; removing an entry from the catalog leaves its older media available to local reviews.

## Docker on an Oracle VPS, deployed by GitHub Actions

The repository includes a small Python image, `compose.yaml`, and a Caddy HTTPS proxy. This runs **hosted mode** on either ARM64 (Oracle Ampere A1) or AMD64. It does not install MediaPipe, OpenCV, FFmpeg, or Node on the VPS. The app has no published Docker port; only Caddy publishes ports 80 and 443. The domain must have a DNS record pointing at the VPS, and both the OCI network ingress rules and the VM's firewall must permit inbound TCP 80 and 443. Keep SSH access on port 22 (or your configured port). Install Docker Engine with the Compose plugin on the VPS first. For Ubuntu ARM, use [Docker's Ubuntu installation guide](https://docs.docker.com/engine/install/ubuntu/) and [Oracle's network rules guide](https://docs.oracle.com/en-us/iaas/Content/Network/Concepts/securityrules.htm).

Oracle Compute supports SSH and therefore ordinary SCP when SSH file transfer is enabled. This deployment does not use SCP: GitHub Actions runs a command over SSH; the VPS fetches the private repository using its own read-only GitHub deploy key and builds the containers locally. Use **two separate SSH key pairs**: one on the VPS for reading this repository, and one held in GitHub Actions for logging in to the VPS. Do not upload either private key to the repository.

### One-time VPS setup

Run these commands in an SSH session on the VPS as the user that will deploy (often `ubuntu` or `opc`):

```sh
sudo usermod -aG docker "$USER"
sudo mkdir -p /opt/still/data
sudo chown "$USER:$USER" /opt/still
sudo chown 10001:10001 /opt/still/data
```

Log out and reconnect so the new Docker group membership takes effect. Docker group membership grants root-equivalent control of the VM; use a dedicated VPS login if other people share it. The app runs as UID 10001 and writes only under `/opt/still/data`.

Create the repository key on the VPS, then add the printed **public** key under this private repository's **Settings → Deploy keys → Add deploy key**. Leave **Allow write access** unchecked.

```sh
mkdir -p ~/.ssh && chmod 700 ~/.ssh
ssh-keygen -t ed25519 -f ~/.ssh/still_repo -N ''
cat ~/.ssh/still_repo.pub
```

Before cloning, add GitHub's SSH host key to the VPS's `known_hosts`. Check the fingerprint against [GitHub's published SSH fingerprints](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/githubs-ssh-key-fingerprints) before accepting the scan. Configure this key only for the repository:

```sh
ssh-keyscan -t ed25519 github.com > /tmp/still-github-host-key
ssh-keygen -lf /tmp/still-github-host-key
```

After the fingerprint matches GitHub's published Ed25519 fingerprint, continue:

```sh
cat /tmp/still-github-host-key >> ~/.ssh/known_hosts
cat >> ~/.ssh/config <<'EOF'
Host github-still
    HostName github.com
    User git
    IdentityFile ~/.ssh/still_repo
    IdentitiesOnly yes
EOF
chmod 600 ~/.ssh/config ~/.ssh/still_repo
git clone git@github-still:swanjohn99/aslVideoEval.git /opt/still/app
```

Create a VPS-only environment file outside the Git checkout. Replace the domain with yours. The generated password is the site's HTTP Basic password for user `teacher`; retrieve it on the VPS and store it in your password manager. Do not put this file or password in GitHub Actions secrets.

```sh
umask 077
printf 'SITE_DOMAIN=%s\nSTILL_DATA_DIR=/opt/still/data\nASL_HOSTED_PASSWORD=%s\n' \
  'review.example.org' "$(openssl rand -hex 32)" > /opt/still/still.env
grep '^ASL_HOSTED_PASSWORD=' /opt/still/still.env
```

To start once by hand, or to troubleshoot from the VPS:

```sh
cd /opt/still/app
docker compose --env-file /opt/still/still.env up -d --build --wait
docker compose --env-file /opt/still/still.env ps
```

Open `https://your-domain/` and sign in as `teacher`. Caddy obtains and renews the HTTPS certificate automatically when DNS and ports 80/443 are working. On first use, the empty library is normal. The data to back up is `/opt/still/data/hosted-library/`, including both `catalog.json` and `media/`; also retain `/opt/still/still.env` and the Docker volume `still_caddy_data` for certificate state. Do not commit these files. If migrating an existing installation, place the migration package's `catalog.json` and `media/` in `/opt/still/data/hosted-library/` while the app is stopped, and ensure UID 10001 can write them.

### Configure the deployment action

Create a **different** SSH key pair for GitHub Actions on your computer. On Windows PowerShell, run the following; press Enter twice for an empty passphrase so the action can use the key unattended. Replace `ubuntu@YOUR_VPS_IP` with the SSH login that already works for you:

```powershell
ssh-keygen -t ed25519 -f "$HOME\.ssh\still_actions"
Get-Content "$HOME\.ssh\still_actions.pub" | ssh ubuntu@YOUR_VPS_IP 'umask 077; mkdir -p ~/.ssh; cat >> ~/.ssh/authorized_keys; chmod 600 ~/.ssh/authorized_keys'
```

Add the *entire contents* of the local `still_actions` private key as the GitHub repository secret `VPS_SSH_KEY`. Do not use the VPS-to-GitHub deploy key here. Verify the VPS SSH host fingerprint through your existing trusted session and compare it with the fingerprint of a freshly scanned key; only then save that scanned `known_hosts` line as secret `VPS_SSH_KNOWN_HOSTS`:

```powershell
ssh ubuntu@YOUR_VPS_IP 'ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub'
ssh-keyscan -t ed25519 YOUR_VPS_IP 2>$null | Set-Content "$HOME\.ssh\still_vps_known_hosts"
ssh-keygen -lf "$HOME\.ssh\still_vps_known_hosts"
```

The host field in `VPS_SSH_KNOWN_HOSTS` must match the exact `VPS_HOST` value and `VPS_PORT` (for a nonstandard port, OpenSSH uses `[host]:port`; add `-p PORT` to `ssh-keyscan`). Do not use `StrictHostKeyChecking=no`.

Set these values under **Settings → Secrets and variables → Actions**:

| Type | Name | Value |
| --- | --- | --- |
| Variable | `VPS_HOST` | VPS public IP or SSH hostname |
| Variable | `VPS_USER` | VPS deployment login, such as `ubuntu` or `opc` |
| Variable | `VPS_PORT` | SSH port; leave empty for 22 |
| Secret | `VPS_SSH_KEY` | Dedicated Actions-to-VPS private key |
| Secret | `VPS_SSH_KNOWN_HOSTS` | Verified SSH host-key line for `VPS_HOST` |

The workflow at `.github/workflows/deploy-vps.yml` is skipped until `VPS_HOST` and `VPS_USER` are set. After setup, choose **Actions → Deploy hosted site to VPS → Run workflow** for the first deployment. Every later push to `main` deploys that exact commit. The action refuses a dirty checkout or a non-fast-forward update, validates the Compose configuration, rebuilds the small image, and waits for the authenticated health check. It does not overwrite `/opt/still/data` or `/opt/still/still.env`. Inspect `docker compose --env-file /opt/still/still.env logs --tail=100` on the VPS if a deployment fails. GitHub-hosted runners need inbound SSH access to your VPS; see [GitHub's hosted-runner networking notes](https://docs.github.com/en/actions/reference/runners/github-hosted-runners#ip-addresses) if your SSH firewall restricts source IPs.

## Use a local folder

Open the HTTPS website in current desktop Chrome or Edge. Select **Browse for video**, choose a folder, and grant read/write access. The selected folder is the breadcrumb root, whatever its name. Still opens the alphabetically first eligible subfolder, then keeps descending until there are no eligible children. Use the breadcrumb buttons to open an ancestor directly, its dropdowns to switch siblings, or **Open a subfolder** for another branch. Videos directly in the current folder appear in its list. `data` and `deleted files` are excluded from browsing; `evaluated` is opened only through the read-only **View evaluated videos** button.

Each reviewed folder owns:

- `data/still-reviews.json`: versioned review document with stable IDs, relative filenames, feedback timestamps, notes, pinned library attachments, trim metadata, and export records.
- `data/media/`: private teacher recordings. Original student videos are never rewritten.
- `evaluated/`: final MP4s. A second export keeps the existing `Student.mp4` as `Student (1).mp4`, then increments the number.

Browser IndexedDB remembers the selected directory handle, position in the tree, and an unsaved draft after a failed write. Session storage remembers the selected video and playback position in that window. The folder files remain authoritative. Browser permission may expire; use **Reconnect folder** or **Browse for video** again. Moving the whole folder preserves its reviews because file references are relative. Keep all three directories together in your ordinary local backup.

Student preview is a quick editable view: it seeks the local source files and overlays responses without encoding. Only **Export final MP4** starts a WebCodecs worker. Export reads local `File` objects and authenticated library assets, then writes the result to local `evaluated/`. It does not upload the student video or MP4. Cancelled rendering leaves completed exports intact. Unsupported source codecs produce a playback error; hosted mode does not alter originals or run automatic conversion or motion tracking.

Recordings are saved in `data/media/` by default. Choose **Save attached private clip to library** or **Save correction to library** to upload one explicitly. Imported reusable clips also upload when saved. Removing a library entry does not detach it from existing local reviews. A local review pins the exact asset ID and subtitle it used. The remote service cannot inspect local usage when a shelf entry is removed.

The browser's File System Access API requires a secure context and user interaction for folder selection. Stored handles do not guarantee lasting permission. See [Chrome's file access guide](https://developer.chrome.com/docs/capabilities/web-apis/file-system-access) and [MDN's directory picker reference](https://developer.mozilla.org/en-US/docs/Web/API/Window/showDirectoryPicker).

## Migrate an existing local installation

Run the migration script **on the computer with the original installation and video folders**. It reads the old SQLite workspace. Its default is a read-only report:

```sh
python scripts/migrate_hosted.py --source-data data --library-package /path/to/library-package
```

After inspecting the report, run the same command with `--apply`. It writes `data/still-reviews.json` and copies private recordings into each corresponding source folder. It creates a separate `library-package` with `catalog.json` and `media/` for remote deployment. Copy **those two items only** into the server's `<data>/hosted-library/` while the hosted service is stopped, then restart it. This package contains current reusable recordings and historical versions referenced by saved reviews; student media, timestamps, and notes stay local. IDs are preserved. The script also writes `migration-report.json` in the package with unresolved files. It does not overwrite existing review sidecars or a preexisting package catalog; resolve those reports before switching over. Keep a backup of the old installation until every folder and attachment has been checked.

The existing local installation remains available through its original launcher. Run `npm run test:hosted` for the hosted browser workflow, `python -m unittest tests.test_hosted tests.test_hosted_migration` for server and migration checks, and the existing local test suites for compatibility. The browser test uses FFmpeg only to generate its fixture; hosted use does not require FFmpeg on the teacher's computer.
