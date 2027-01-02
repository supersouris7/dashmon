# Install Dashmon and its agents

## Choose your installation

- **Primary**: the dashboard, installed once.
- **Agent**: optional; installed on every other machine you want to monitor.
- **Portainer**: paste the stack into **Stacks → Add stack → Web editor**.
- **Docker Compose**: paste the same stack into `compose.yaml`, then run
  `docker compose up -d` from its folder.

The examples use `unstable`, updated from `main`. For a stable release, replace
it with a published version that includes the agents. The examples create named
Docker volumes: do not delete them during an upgrade.

## 1. Prepare the secrets

Generate **two distinct values**, one for the primary encryption key and one for
the token shared by the agents:

```sh
openssl rand -base64 32
openssl rand -base64 32
```

Also pick a password for the primary. Agents have no login page and need no
value: the primary pairs them by itself. Never publish these values.

| Variable | Primary | Agent |
| --- | --- | --- |
| `DASHMON_PASSWORD` | Dashboard password | Not needed |
| `DASHMON_MASTER_KEY` | Widget secret encryption key, **required** | Not needed |
| `DASHMON_SYNC_TOKEN` | Not needed | Optional pairing key (see below) |

Keep a backup of the master key: if it changes, previously encrypted widget
secrets become unreadable. Generate it with `openssl rand -hex 32`.

### Where to enter the values

**Portainer:** on the stack page, under **Environment variables**, add the names
and their values, then click **Deploy the stack**. The variables are visible to
Portainer administrators: protect that access.

**Docker Compose:** in the same folder as `compose.yaml`, create a private
`.env` file and open it in your editor:

```sh
umask 077
touch .env
nano .env
```

Enter the names below with your values (primary only: an agent needs none).
Never commit `.env`.

```dotenv
DASHMON_PASSWORD=
DASHMON_MASTER_KEY=
```

## 2. Install the primary

Paste this stack into Portainer or into `compose.yaml`:

```yaml
services:
  dashmon:
    image: supersouris7/dashmon:unstable
    container_name: dashmon
    restart: unless-stopped
    read_only: true
    cap_drop:
      - ALL
    security_opt:
      - no-new-privileges:true
    ports:
      - "8080:8080"
    environment:
      DASHMON_PASSWORD: ${DASHMON_PASSWORD:?Set DASHMON_PASSWORD}
      DASHMON_MASTER_KEY: ${DASHMON_MASTER_KEY:?Set DASHMON_MASTER_KEY}
      DASHMON_SYNC_TOKEN: ${DASHMON_SYNC_TOKEN:-}
    volumes:
      - dashmon-data:/app/data

volumes:
  dashmon-data:
```

With Compose, from the folder that contains `compose.yaml` and `.env`:

```sh
docker compose up -d
docker compose ps
```

Open your server address on port **8080** and sign in. In `8080:8080`, the first
number is the server port; change it if it is already taken. The second is
Dashmon's internal port: leave it at `8080`.

These ports are published on the server interfaces. Limit access with a firewall
and use HTTPS or a trusted private network. For local-only access through a proxy
on the same server, use `127.0.0.1:8080:8080` instead.

For HTTPS access with nginx, follow the **[HTTPS with nginx](HTTPS.md)** guide:
copy-paste configuration, Let's Encrypt or local certificate, and checks.

## 3. Install an agent

On the machine to monitor, create **another stack**. It needs no variable: the
agent generates its own token when the primary pairs it.

```yaml
services:
  dashmon-agent:
    image: supersouris7/dashmon:unstable
    container_name: dashmon-agent
    restart: unless-stopped
    read_only: true
    cap_drop:
      - ALL
    security_opt:
      - no-new-privileges:true
    ports:
      - "8081:8080"
    environment:
      DASHMON_MODE: agent
    volumes:
      - dashmon-agent-data:/app/data
      # Optional: host disk, read-only.
      # - /:/host:ro

volumes:
  dashmon-agent-data:
```

With Compose, create a separate folder, put this stack and its own `.env` in it,
then run `docker compose up -d`. The container names above let you use the
integration guides' commands directly; adapt them if you install several
instances on the same server.

The named volume keeps the agent settings. To use a host folder instead, replace
`dashmon-agent-data:/app/data` with the absolute path of your folder followed by
`:/app/data`, then remove the final `volumes` section. The folder must be
writable by the container UID `1000`.

1. On the primary: **Settings → Agents → Pairing**, then **Add agent**. Enter
   the agent full address, for example `http://exemple.lan:8081`, then name the
   tab if you want. Pick an **Associated host** (created beforehand in
   **Settings → Dashboard → Hosts**): the agent's supervision cards reuse its
   color and icon. Without a host, the pairing still works but the cards keep
   their default appearance.
2. Click **Test connection**, then **Save**. The first test (or the first save)
   pairs the agent: it generates its own token, which the primary keeps,
   encrypted with the master key. Nothing to copy. The test first checks,
   without any token, that the address answers as a Dashmon agent; the token is
   sent only then, so a typo never hands it to another machine. An `http://`
   address shows a warning: the token then crosses the network in clear,
   prefer HTTPS ([docs/HTTPS.md](HTTPS.md)). This agent appears by name under
   **Supervision**, next to **Local** (the primary). Select its name to configure
   it without leaving the primary. Both use the same form: general settings,
   WireGuard, SMART, APT, OpenCode and Claude Code, with setup help in each
   section. The icon next to the panel title sets the icon of the agent's tab
   on the Supervision page.
3. Set the host name and the options you need, then **Save**. To measure the host
   disk, uncomment the `/host:ro` mount, redeploy and enter `/host` in the disk
   path field. Otherwise the measurement covers the container.

Both testing and configuration use the **primary** network and certificate.
The token never goes to the browser. Only test a trusted address: the token is sent to it. Restrict the
agent port and protect the traffic with HTTPS or a trusted private network.

Upgrade the primary and agents before using remote configuration. Older agents
still provide metrics, but their settings require an upgrade. Existing data
volumes are preserved; `DASHMON_PASSWORD` on an agent is no longer used. The
container and host mounts remain read-only; only the agent data volume stores
its settings. No host command can be launched from this interface.

Keep the primary and its agents on the same image. When an agent runs another
build, its Supervision tab says so and shows both versions: a card or a setting
added in the newer build is missing until the older one is updated. An agent
too old to tell its version is reported as such.

## 4. Add WireGuard, SMART, APT or usage statistics

Install the scripts **on every host concerned**, not inside the agent. The
quickest way is the setup tool: install it once per machine, then pick the
scripts in its menu; it writes the cron lines and finds the agent container by
itself ([host scripts](SCRIPTS.md)):

```sh
sudo curl -fsSL https://raw.githubusercontent.com/supersouris7/dashmon/main/deploy/setup.sh -o /usr/local/bin/dashmon-setup.sh
sudo chmod 755 /usr/local/bin/dashmon-setup.sh
sudo dashmon-setup.sh
```

By hand, use the agent container name in the commands and the cron job. The
guides provide the full commands:

- [WireGuard: install and schedule the dump](WIREGUARD.md)
- [SMART: install and schedule the dump](SMART.md)
- [APT: install and schedule the updates](APT_UPDATES.md)
- [OpenCode: schedule the usage statistics](OPENCODE.md), on the hosts running OpenCode
- [Claude Code: schedule the usage statistics](CLAUDE_CODE.md), on the hosts running Claude Code
- [Claude team: follow the sessions and agents](CLAUDE_TEAM.md), on the hosts running Claude Code
- [Directories: measure selected directories](DIRECTORIES.md)

The reports stay optional. APT **actually installs updates**; its automatic
reboot is disabled unless explicitly enabled.

## 5. Upgrade and back up

**Portainer:** open the stack, then **Pull and redeploy** asking for the image
download. Keep the volume and the environment variables.

**Compose:** in each stack folder:

```sh
docker compose pull
docker compose up -d
```

Back up the primary data volume and its master key separately. Each agent has
its own configuration volume. Upgrading an image does not upgrade the scripts
installed on the hosts.

## Pairing and its token

An agent accepts **the first primary that pairs it**, then only that one. Pair
it right after deploying it. Its log says so as long as it is not paired.

To choose in advance which primary may pair an agent, set the same
`DASHMON_SYNC_TOKEN` (`openssl rand -base64 32`) on that agent and on the
primary: the agent then only accepts a pairing from a primary presenting it.
Once paired, the agent uses its own token and this key no longer opens it.

To pair an agent again (new primary, primary data lost, token that may have
been seen), release it, then test it again from the primary:

```sh
docker exec dashmon-agent rm /app/data/agent-token
```

If the file exists but cannot be read (wrong owner or mode, disk error), the
agent refuses every request and every pairing with an HTTP 503, and its log
gives the error code. Fix the file: no restart or new pairing is needed.

### Moving from a shared token

Earlier versions used one `DASHMON_SYNC_TOKEN`, identical on the primary and on
every agent. Nothing to do: on its next contact with each agent, the primary
pairs it with that token, and the agent switches to a token of its own. The
variable can then be removed from the stacks.

## Quick troubleshooting

| Problem | Check |
| --- | --- |
| Port already in use | `sudo ss -ltnp`; change the left-hand port in `ports`. |
| Agent unreachable | Check its port, the firewall and the address from the primary. |
| Agent already paired with another dashboard | Release it (`docker exec <agent> rm /app/data/agent-token`), then **Test connection**. |
| Certificate or DNS error | See [DNS and certificates](../deploy/DEPLOYMENT.md#7-monitoring-lan-domains-lan-local). |
| No SMART, APT or WireGuard data | Check the script and the container name on the host concerned. |
| Mounted folder not writable | The container uses UID `1000`; check the folder owner and permissions. |

The [deployment documentation](../deploy/DEPLOYMENT.md) also covers the proxy,
DNS, certificates and the optional Docker socket. For a step-by-step HTTPS
setup, see [HTTPS with nginx](HTTPS.md).
