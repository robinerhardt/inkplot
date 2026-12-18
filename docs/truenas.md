# InkPlot on TrueNAS Community Edition

Use a TrueNAS version with Docker Compose custom apps. The example uses a private
local image and an SSH tunnel to one computer. It needs no registry, USB access,
privileged container or open LAN port. The installation still needs testing on a NAS.

## 1. Prepare storage

1. In **Datasets**, choose your pool and create an `inkplot` dataset with two child
   datasets, `data` and `secret`. The example pool is `tank`. Keep both off SMB and NFS shares.
2. Choose a dedicated unprivileged user and group. Record their numeric UID and GID.
   The [Compose example](truenas-compose.yaml) uses 568 for both as an example.
   A shared apps user may give other apps access. Prefer a separate identity.
3. In **Edit Permissions**, grant this identity traversal of parent directories,
   modify access with inheritance on `data` and only read/traverse on `secret`.
   Keep administrative access. Avoid broad or recursive changes on the parent pool.
4. As administrator, create `/mnt/tank/inkplot/secret/password` in a private editor.
   Use one random password from a password manager (at least 16 characters).
   Allow only administrators and the app identity to read it. Never paste the
   password into YAML or a command. InkPlot has one shared login for all data.

## 2. Transfer a private image

On a computer with Docker Buildx and access to the private repository, run the
following. Replace `USER` and `NAS` with your SSH account and NAS address. Use a
private home directory with room for the archive. SSH access must already be
configured for this account, preferably with keys and restricted to your LAN.

```sh
git clone https://github.com/robinerhardt/inkplot.git
cd inkplot
git rev-parse HEAD
docker buildx build --platform linux/amd64 --load -t inkplot:nas-1 .
docker image save -o ../inkplot-nas-1.tar inkplot:nas-1
scp ../inkplot-nas-1.tar USER@NAS:inkplot-nas-1.tar
ssh USER@NAS
sudo docker image load -i "$HOME/inkplot-nas-1.tar"
sudo docker image inspect inkplot:nas-1 --format '{{.Architecture}}'
exit
```

Record the commit with the image. Keep the archive privately off the NAS in case
local images are pruned. On x86-64 TrueNAS the result should be `amd64`. For an ARM64
Docker host use `linux/arm64` instead. Cross-building needs emulation or a matching
builder. CI exercises both architectures, with ARM64 emulated. This does not imply
that TrueNAS itself runs on ARM.

## 3. Install and connect

1. In [Apps → Discover → ⋮ → Install via YAML](https://www.truenas.com/docs/scale/26/apps/installcustomappscreens/)
   name the app `inkplot`. Paste [truenas-compose.yaml](truenas-compose.yaml).
   Replace both source paths and the UID:GID. Install and wait for **Healthy**.
2. On your computer run `ssh -N -L 127.0.0.1:8787:127.0.0.1:8787 USER@NAS`.
   Leave that terminal open. Visit [InkPlot](http://127.0.0.1:8787) and sign in.
   Stop the tunnel with Ctrl+C. If forwarding is disabled, use the proxy option below.
3. The image checks [/api/health](http://127.0.0.1:8787/api/health) every 30 seconds.
   Check the app logs if unhealthy. For permission errors verify the numeric IDs,
   parent traversal and password file. For a missing image, load the matching archive again.
   Save a disposable document, restart the app and reopen it to verify persistence.

For access from a tablet, use a dedicated HTTPS hostname. A proxy on the host can
forward to `127.0.0.1:8787`. A separate proxy container needs a private shared
Docker network and `http://inkplot:8787` as upstream. Remove the port mapping in
that case. Preserve Host, overwrite forwarded headers, set `INKPLOT_TRUST_PROXY`
to the proxy address seen by InkPlot and retain the password. Follow the
[proxy examples](security.md#behind-a-reverse-proxy). Verify the login cookie is
Secure over HTTPS and direct LAN connections to port 8787 fail.

## 4. Back up, restore and update

- Sync all offline devices first. Download an InkPlot backup in Settings, protect
  it like the originals and keep an encrypted copy off the NAS. Automatic backups
  normally share the data disk. Test a restore on a separate instance with a fresh
  dataset. Review the restore preview before confirming and check a document and
  profile afterwards. App archives omit history, trash, sessions and printer keys.
- For a full copy, stop the app, snapshot the data dataset and replicate securely.
  Protect the password separately. A dataset snapshot includes credentials.
- To update, run `git pull --ff-only` in the clean checkout. Read the
  [changelog](../CHANGELOG.md). Repeat the build and transfer with `nas-2`
  everywhere. After backing up, edit the app YAML to change only the image name.
  Keep the mounts and UID:GID. Verify health, login and saved documents.
- For rollback stop the app. If data formats changed, clone the pre-update
  snapshot to a new dataset and point the old image at the clone. Preserve current
  data until verified. Never run two instances against one data directory.
