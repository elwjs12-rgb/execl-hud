# Excel HUD v3 (iPad/iPhone test)

## GitHub upload
Upload the contents of this folder to the repository root. The root must contain `server.js`, `package.json`, `render.yaml`, and `public/`.

## Render
Create a Web Service from the GitHub repository. Runtime Node, Build `npm install`, Start `npm start`, Free instance. Since a manual Web Service does not automatically apply `render.yaml` environment variables, add `HUD_KEY` yourself under Environment Variables if you want an access code. If set, enter the same value when prompted on each device. If left unset, no code is required (use only for private testing).

## Pages
- `/remote.html` admin remote
- `/rank.html` leaderboard
- `/alert.html` donation alert

## Limitations
Render free instances may sleep and local files are ephemeral. BJ data and uploaded images may be lost after restart/redeploy. For reliable operation, attach persistent storage/database before production use.
