# Hours: a simple time tracker

This is a small web app for tracking billable hours from an iPhone home screen. It has a start/stop timer with Drive, Shoot and Edit labels. When you stop the timer, you can adjust the start and end times before saving. Each project has its own hourly rate (new projects default to $35/hour), and you can export a CSV timesheet for each project.

It's one Node process using the built-in SQLite, with no npm dependencies, in a single Docker container. It has no login, so only run it on a private network such as your VPN.

## Run it

```sh
git clone <this repo> timetracker
cd timetracker
docker compose up -d --build
```

The app is then available at `http://<server>:3000`. To change the port, edit the `ports` line in `docker-compose.yml`. Set `TZ` in the same file to your time zone, because the CSV dates and times use it.

To update after pulling new code, run `docker compose up -d --build` again. Your data is kept in the `timetracker-data` volume.

## Add it to the iPhone home screen

1. Connect the iPhone to the VPN and open `http://<server>:3000` in **Safari**.
2. Tap the Share button, then tap **Add to Home Screen**. It's called "Hours" and has a stopwatch icon.
3. Open it from the home screen. It runs full-screen like an app.

The timer runs on the server, so it keeps counting if the app is closed, the phone locks or the VPN drops. When she opens the app again, it picks up the running time.

## Use it

- **Projects tab:** Add each client project and its rate. Archive a project to hide it from the timer.
- **Timer tab:** Pick a project and a label, then tap **Start**. Tap **Stop** to adjust the times, change the label, add a note, then tap **Save**. **Discard** throws the time away.
- **Entries tab:** Filter by project and period. You'll see the totals for each label, and you can tap an entry to edit or delete it. **+ Add entry** is for time you forgot to track. **Download CSV** exports the selected project and period.

Weeks start on Monday.

## Back up the data

The data is one SQLite file in the Docker volume. To copy it out:

```sh
docker compose exec timetracker node -e "new (require('node:sqlite').DatabaseSync)('/data/timetracker.db').exec(\"VACUUM INTO '/data/backup.db'\")"
docker compose cp timetracker:/data/backup.db ./timetracker-backup-$(date +%F).db
```

## Develop

```sh
node server.js      # http://localhost:3000, data in ./data
npm test            # API tests
node scripts/make-icons.js   # regenerate the icons
```

Requires Node 22.13 or later (for `node:sqlite`).
