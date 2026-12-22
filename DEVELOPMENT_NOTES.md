# AI Development Notes

## Project overview

OSH Webapp is a small, schema-driven database browser and editor. The backend is
Node.js with Express and PostgreSQL; the frontend is Vue 3 using the Options API.
Vue is served locally by `server.js` from the installed `vue` package, so the app
does not depend on a CDN or a frontend build step.

## Repository map

- `server.js` — Express setup, Vue asset route, static frontend, API mounting.
- `src/api.js` — HTTP API routes and database-facing application behavior.
- `src/config.js`, `src/db.js`, `src/schema.js` — configuration, PostgreSQL pool,
  and schema discovery/cache.
- `public/index.html` — Vue template and UI bindings.
- `public/style.css` — frontend styles.
- `public/app.js` — Vue app creation, shared state, lifecycle, computed properties,
  and explicit assembly of feature methods.
- `public/js/` — browser ES modules for API calls, constants, and Vue feature
  methods.

## Frontend module boundaries

- `api.js` — shared JSON fetch helper.
- `constants.js` — domain enums and table-column sets.
- `ui.js` — navigation, dialog focus management, and editor field helpers.
- `table-browser.js` — table listing, schema/filter loading, querying, paging,
  and table value formatting.
- `row-editor.js` — create/edit/delete workflows, field conversion, and room
  assignments.
- `overviews.js` — system and object hierarchy views.
- `watch.js` — MQTT watch dialog, live messages, and actor commands.
- `audio-setup.js` — audio playback actors and audio value references.
- `mqtt-inspector.js` — standalone MQTT Inspector page placed after Audio Setup in
  the main navigation; calculates rolling per-topic rates and distinct payload
  senders resolved through `dm_known_devices` for `osh/#`, using one-second
  buckets to keep UI updates bounded under high message rates.
- `status.js` — device status and warning log streams.

Feature methods use Vue's Options API `this` context and are merged into one Vue
instance in `app.js`; keep cross-feature calls on `this` and avoid duplicate
method names. The HTML template calls these methods directly by name. Live MQTT
streams should be closed when navigating away from their page and in the Vue
`beforeUnmount` lifecycle hook.

The `/statusOverview` and `/systemOverview` URLs are direct snap-in routes.
They initialize the corresponding overview without loading the table list and
hide the navigation shell. The normal root route still loads the table list and
starts with the System Overview.

The frontend supports dark and light themes. `?mode=dark` and `?mode=light`
override the saved theme, while the sidebar toggle updates both the saved theme
and the current URL. The dark theme remains the default.

## Development constraints

- Keep Vue and frontend assets locally served; do not introduce a CDN dependency.
- The frontend is loaded as native browser ES modules and currently has no
  bundler or compile step.
- API behavior is implemented in `src/api.js`; frontend modules call its existing
  endpoints through `public/js/api.js`.
- The package currently exposes `npm start`; check `README.md` for setup,
  configuration, and supported UI behavior.
- Preserve the schema-driven table editor and the specialized overview, MQTT,
  audio setup, status, and warning-log workflows when changing frontend code.
