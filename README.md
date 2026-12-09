# Hours: a simple time tracker

This is a small web app for tracking billable hours from an iPhone home screen. It has a start/stop timer with Drive, Shoot and Edit labels. When you stop the timer, you can adjust the start and end times before saving. Each project has its own hourly rate (new projects default to $35/hour), and you can export a CSV timesheet for each project.

It's one Node process using the built-in SQLite, with no npm dependencies, in a single Docker container. It has no login, so only run it on a private network such as your VPN.

## Run it with Portainer

Use either of these options. Both keep the data in a named volume called `timetracker-data` (Portainer adds the stack name to the front). The volume survives stack updates and redeploys. Just don't delete the volume itself.

### Option A: Build from the Git repo (simplest)

1. In Portainer, go to **Stacks**, then **Add stack**, then **Repository**.
2. Enter the repository URL `https://github.com/Gorbataras/timetracker`, set the reference to `refs/heads/main` and set the compose path to `docker-compose.yml`. If the repo is private, turn on **Authentication** and enter a GitHub personal access token with read access.
3. Optionally, turn on **GitOps updates** so Portainer pulls and rebuilds when the repo changes.
4. Click **Deploy the stack**.

Portainer builds the image on your server from the `Dockerfile`.

### Option B: Use the prebuilt image (web editor)

Each push to `main` runs a GitHub Action that publishes `ghcr.io/gorbataras/timetracker:latest` for both amd64 and arm64.

1. The first time, make the package public. On GitHub, go to your profile, then **Packages**, then **timetracker**, then **Package settings**, and set the visibility to **Public**. If you'd rather keep it private, add `ghcr.io` as a registry in Portainer and log in with a personal access token.
2. Go to **Stacks**, then **Add stack**, then **Web editor**, and paste the contents of [`portainer-stack.yml`](portainer-stack.yml). Then deploy.
3. To update, open the stack and click **Update the stack** with **Re-pull image** turned on.

### Settings

You can change these in the compose file or in Portainer's stack editor:
- `ports`: the host port is 12405 (`12405:3000`); change the left side to use another port.
- `TZ`: your time zone, which the CSV dates and times use.
- `DEFAULT_RATE`: the rate that new projects start with.

### Plain Docker Compose

```sh
docker compose up -d --build
```

## Add it to the iPhone home screen

1. Connect the iPhone to the VPN and open `http://<server>:12405` in **Safari**.
2. Tap the Share button, then tap **Add to Home Screen**. It's called "Hours" and has a stopwatch icon.
3. Open it from the home screen. It runs full-screen like an app.

The timer runs on the server, so it keeps counting if the app is closed, the phone locks or the VPN drops. When she opens the app again, it picks up the running time.

## Use it

- **Projects tab:** Add each client project and its rate. Archive a project to hide it from the timer.
- **Timer tab:** Pick a project and a label, then tap **Start**. Tap **Stop** to adjust the times, change the label, add a note, then tap **Save**. **Discard** throws the time away.
- **Entries tab:** Filter by project and period. You'll see the totals for each label, and you can tap an entry to edit or delete it. **+ Add entry** is for time you forgot to track. **Download CSV** exports the selected project and period.

Weeks start on Monday.

## Back up the data

The data is one SQLite file in the Docker volume. To copy it out, you can use the container console in Portainer or run this from a shell:

```sh
# On the server: find the container's name (Portainer names it like timetracker-timetracker-1)
docker ps --filter name=timetracker
docker exec <container> node -e "new (require('node:sqlite').DatabaseSync)('/data/timetracker.db').exec(\"VACUUM INTO '/data/backup.db'\")"
docker cp <container>:/data/backup.db ./timetracker-backup-$(date +%F).db
```

## Develop

```sh
node server.js      # http://localhost:3000, data in ./data
npm test            # API tests
node scripts/make-icons.js   # regenerate the icons
```

Requires Node 22.13 or later (for `node:sqlite`).
