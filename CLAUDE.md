# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Raahi Beats is a MERN-stack music streaming site (browse/stream songs, artists, playlists, liked songs, and real-time 1:1 chat). It was built as a college project and is now being refactored toward industry-standard code quality — see the "Known Issues / Refactor Backlog" section below for the active punch list, and `docs/frontend-optimization-backlog.md` for the more detailed frontend-specific performance/smoothness backlog (re-render/memoization, effect hygiene, asset loading).

## Commands

Run from the repo root unless noted.

```bash
npm install               # backend deps
npm run client-install    # frontend deps (client/)

npm run server            # backend, nodemon, reads .env, listens on PORT or 8000
npm run client            # frontend, react-scripts start, http://localhost:3000

npm start                 # backend only, no nodemon (production-style)
npm run client-build      # frontend production build → client/build
```

There is no test suite in either package (`npm test` in both `package.json`s is a placeholder/CRA default). There is no lint config in the root package; the client only has the default CRA `eslintConfig: { extends: ["react-app", "react-app/jest"] }` in `client/package.json`.

### Environment variables

Root `.env` (not committed, must be created manually per the README): `MONGO_URI`, `JWT_SECRET_KEY`, `PORT` (defaults to 8000), `NODE_ENV` (gates cookie `secure`/`sameSite` flags — see below).

**As of 2026-07-27, `client/.env` is a generated file — do not hand-edit it.** The root `.env` is now the single authored source of truth for `REACT_APP_HOST` (and any future `REACT_APP_*` var). `scripts/sync-client-env.js` reads `process.env` (loading the root `.env` via `dotenv` if present — a no-op if it isn't), filters for `REACT_APP_*`-prefixed keys, and writes just those into `client/.env`. It's wired into `client/package.json`'s `prestart` and `prebuild` hooks, so it runs automatically before `npm run client` and `npm run client-build`; it can also be run manually via `npm run sync-client-env` from the root. This solves two problems: CRA (`react-scripts`) only ever reads `.env` files from its own project root (`client/`), never a parent directory, and `REACT_APP_*` vars are inlined into the bundle at _build_ time, not read at runtime — so this has to run before every client build, not just once. On Render, since dashboard-configured env vars are injected directly into `process.env` for the build step (no physical `.env` file needed there), the same script works unmodified, because `REACT_APP_HOST` is set in that Render service's dashboard (confirmed by Rahul).

`client/.env` is no longer tracked in git; it is gitignored and regenerated locally by the sync script. Don't re-add it.

All backend env access goes through `config/index.js`, which loads `dotenv`, fails at boot if `MONGO_URI` or `JWT_SECRET_KEY` is missing, and exports a frozen config object. It must be the first `require` in `index.js`. The MongoDB database name (`raahi-beats-mern`) and the CORS allowlist also live there. No other file reads `process.env.JWT_SECRET_KEY` directly; use `config.jwt.secret`. Don't add frontend build vars (`REACT_APP_*`) to the backend's required list: the server never reads them, and a missing one would stop it from booting on Render.

MongoDB is connected through `infra/database/mongoose.js` (a `MongoDatabase` singleton with `connect()`/`disconnect()`, plus a synchronous `isConnected()` that reports the live connection state for the health check); `index.js` does not require `mongoose` directly. Any future database gets its own file in `infra/database/` with the same `connect()`/`disconnect()` contract.

## Architecture

### Backend (repo root)

Express app in `index.js`. Middleware order matters there: `config` → json/cookies/CORS → `trust proxy` (production/staging only) → `GET /api/health` → `/api/uploads` → the six routers → JSON 404 for unmatched `/api/*` → `client/build` static + `GET *` SPA fallback → global `errorHandler` (must stay last). An async `start()` connects MongoDB **before** `server.listen`, exits with code 1 if that fails, and then registers SIGTERM/SIGINT graceful shutdown (closes Socket.IO, the HTTP server and Mongo).

Layering is mid-migration. The **user domain** is split into `controllers/user.controller.js` → `services/user.service.js` → `repositories/user.repository.js`, with `validators/user.validator.js`, plus shared infra: `errors/AppError.js`, `middlewares/asyncHandler.js`, `middlewares/errorHandler.js`, `Utils/authCookies.js`, `Utils/fileCleanup.js`. Follow that pattern when migrating the other five routers, which still keep Mongoose queries and business logic directly in the route handlers.

The **songs domain** has started. Three list endpoints share one `songsService.list({ user, page = 1, limit = 10, search, sort, filter })` in `services/songs/songs.service.js`, a class singleton that merges the search filter with `filter`, then runs `aggregate` (`$match` → `$sort` → `$skip`/`$limit` → `$project` → `$lookup` of artists) and `countDocuments` on the same match, and marks liked songs with the public `markLiked(songs, user)`. The `$project` keeps only `title, artists, album, releaseDate, duration, filePath, coverImage, shortenURL, playCount` (plus `_id`); check the client before adding a field the UI needs or dropping one. Its callers:

- `POST /api/songs`: goes through `validators/songs.validator.js` first (`validateQuery`: converts and checks `page`/`limit`, caps `limit` at 500, requires `search` to be a single string). Uses the default sort, `{ title: 1, _id: -1 }`.
- `/get/newrelease`: `limit: 10`, `sort: { releaseDate: -1, _id: -1 }`.
- `/get/oldsongs`: `limit: 10`, the same sort, and `filter: { releaseDate: { $lte: <20 years ago> } }`.
- `/likedSongs` (`data.userLiked`, logged-in only), via `songsService.likedByUser({ user })`, which throws 400 without a user and returns the songs array: `limit: 500`, `filter: { _id: { $in: <user's favourites with category "Song"> } }`. A user with more than 500 liked songs gets only the first 500 by title.

`/likedSongs`' public half (`data.songs`, shown as "Top 10 Liked Songs") is `songsService.popular({ user })`, which returns an array from its own aggregate: score = `playCount*0.4 + likes*0.6`, `$sort { score: -1, _id: -1 }` → `$limit 10` → the same `$project` and `$lookup` as `list()` → `$sort { title: 1, _id: -1 }`, then `markLiked`. Keep the two sorts separate: merged into one, the first key wins and the top 10 is picked alphabetically. The `$project`/`$lookup` stages are written out in both `list()` and `popular()`; extract them into one private method in the service. The `/likedSongs` handler itself is now just the two service calls.

**Likes**: `PUT /api/songs/:id/like` and `DELETE /api/songs/:id/like` (`decodeToken`; 400 for an invalid ObjectId, 404 for a missing song, **204** with no body on success) call `songsService.handleLikeAndUnlike({ id, userId, action })`. It changes the user's `favourites` with one `updateOne` whose filter only matches when the state actually changes (`"favourites._id": { $ne: id }` + `$push` to like, `"favourites._id": id` + `$pull` to unlike), and only when `modifiedCount === 1` does it `$inc` the song's `likes` and (one `updateMany`) its artists' `likedCount`, by ±1. Unlike guards both counters with `$gt: 0`. So repeated or concurrent requests are no-ops, and the client never sends a number. On the client, `SongState.updateLikeAndUnlike({ songID, like })` returns `true`/`false` (check `response.ok`; a 204 has no JSON to parse), and the hearts in `SongCardXL`, `SongCardMedium` and `FullScreen` use `handleOnClickLikeUnlikeUpdate` from `client/src/Utils/utilities.js`, which flips the heart and reverts it if the request fails (a `useLikeToggle` hook is planned, frontend backlog #20).

**Plays**: `POST /api/songs/:id/plays` (`optionalAuth`; 400 invalid id, 404 missing song, **204**) calls `songsService.recordPlay({ id, user, listener })`. The listener is the user's id when logged in, otherwise `req.ip`. Deduplication uses the `Play` model (`models/PlaySchema.js`: `{ song, listener, createdAt }`, a **unique** `{ song: 1, listener: 1 }` index and a TTL of 1800 s on `createdAt`): the service inserts a row first, and a duplicate-key error (`11000`) means "already counted in the last ~30 min", so it returns without counting. Only after a successful insert does it `$inc` the song's `playCount`, its artists' `playedCount` (one `updateMany`) and the user's `plays`. If those fail after the insert, the play goes uncounted rather than counted twice (deliberate). Every `updateOne` needs an explicit filter: `Model.updateOne({ $inc: … })` with one argument updates the **first document in the collection** (this bit the like and play code in review). Don't call `syncIndexes()` at module load: an un-awaited rejection there crashed the process on a slow Atlas connect. On the client, `AudioState.play()` counts real listening per play-through in local variables inside the `timeupdate` listener (ignoring jumps from seeking, `delta` outside 0–2 s) and calls `SongState.updatePlays` once at `Math.min(30, duration * 0.9)` seconds; `updatePlays` never alerts. Future scope (not built): Redis buffering and a device ID, see backend backlog #36.

Every `sort` must end with an `_id` tiebreaker, otherwise songs with equal keys come back in an unstable order. `sort` and `filter` are set by the route, never taken from the request. `filter` is combined with the search filter by object spread, so a `filter` containing its own `$or` would silently replace the search. Use `$and` if that ever happens. There is no controller or repository yet: the handler still lives in `SongsRoute.js`, and the service calls Mongoose directly. The file layout and export style also differ from the user domain (a `services/songs/` subfolder and a class, versus flat files exporting functions). Settle on one before migrating the next domain.

- `routes/` — one router per resource: `UsersRoute` (signup/login/logout, now just wiring), `SongsRoute`, `ArtistsRoute`, `PlaylistRoute`, `ChatsRoute` (contacts + message history), `UtilsRoute` (share-link/short-link generation).
- `models/` — Mongoose schemas: `UserSchema`, `SongSchema`, `ArtistSchema`, `PlaylistSchema`, `ChatSchema`, `ContactsSchema`.
- `middlewares/` — `decodeToken.js` exports `{ decodeToken, optionalAuth }` (destructure it; the module itself is not a function). `decodeToken` requires a JWT cookie, sets `req.user` to the user **ID**, and returns 401 otherwise. `optionalAuth` never rejects and sets `req.optionalUser` to the user **object** (lean) or `null`. Both are applied per route, not globally. Also `multer.js` (song/artist uploads, multer 2.x, 20 MB per file and at most 2 files) and `UserFileUpload.js` (avatar upload).
- `websocket/chatWebsocket.js` — Socket.IO server mounted at namespace `/api/chatnamespace`, handles `register` (bind socket id to a `ChatSchema` doc by user email) and `private-message` (persists to both sender's and receiver's `ChatSchema` doc, relays live if the receiver's socket is known).
- `Utils/fileCleanup.js` — the only upload-cleanup helper (the old `Utils/DeleteFile.js` was deleted in `350cdd1`). Route code shouldn't call it directly: throw, and `errorHandler` calls it.
- **Error-handling pattern for route handlers**: wrap each handler in `asyncHandler`, don't write `try/catch`, and `throw` an `AppError` helper (`badRequest`, `notFound`, `conflict`, …) for expected failures. The global `errorHandler` formats the response as `{ success: false, error }`, deletes any uploaded files, and maps JWT errors to 401. Done so far for `UsersRoute`, `SongsRoute`, `ArtistsRoute`, `PlaylistRoute` and `UtilsRoute`; only `ChatsRoute` remains. Ownership checks query `{ _id, user: req.user }` and return 404 when nothing matches.
- **User input in `$regex`** must go through `escapeRegex(...)` from `Utils/utilities.js` (the one shared copy). Duplicate-name checks anchor it with `^…$` so they match the whole name, not a substring. Exact-match fields like `shortenURL` are not escaped.
- **Optional identity on read endpoints**: add the `optionalAuth` middleware to the route and read `req.optionalUser`. Don't call `JWT.verify` in a handler. It treats a missing, invalid or expired token (or a deleted user) as anonymous. It reads the `token` cookie first and **falls back to `req.body.userToken`**: the client's fetches don't send `credentials: "include"`, so the cookie never arrives cross-origin in local dev (it does on Render, same origin). Keep the fallback until the client sends credentials. Never set `req.user` here, because ownership checks treat `req.user` as an ID. Used on `POST /songs`, `/songs/get/newrelease`, `/songs/get/oldsongs`, `/songs/likedSongs` and `/playlist/get/public`. The old `getOptionalUser` helper is gone.
- **`POST /api/songs` is paginated** (`page`, `limit`; response `{ success, total, songs, hasMore }`, where `total` is the overall match count). Each song's `artists` is joined via `$lookup` and narrowed to `{ _id, name, shortenURL }`. The client needs `shortenURL` for `/artists/:shortenURL` links, and the copies embedded in songs lack it. Artist order within a song is not preserved (accepted). The client hasn't been updated (frontend backlog #19), so Home "All Songs" and search currently show only the first 50 results. `/get/newrelease` and `/get/oldsongs` return the same `{ success, total, songs, hasMore }` shape, with the same narrowed artists. Their `total` is now the overall match count, not the 10 returned; the client reads only `data.songs` from them.
- `uploads/` — local disk storage for song/artist/user media, served statically at `/api/uploads`. **This directory is committed to git** (252 binary files).

**Data model quirks to know before touching schemas**: Songs/Artists cross-reference each other by embedding `{_id, name}` pairs rather than using Mongoose `populate` (population would break anyway — `ArtistSchema.songs` sets `ref: "Songs"` and `ChatSchema.user` sets `ref: "Users"`, but the actual registered model names are singular `"Song"`/`"User"`). Route handlers re-fetch and re-embed data manually (`JSON.parse(JSON.stringify(doc))` is the dominant pattern for turning a Mongoose doc into a plain object across almost every route, instead of `.lean()`). "Liked" status for a song/artist is computed per request: `optionalAuth` loads the user, and the handler cross-checks `User.favourites`. `songsService.markLiked` does this with a `Set` for every songs endpoint; only `/playlist/get/public` still has its own `.some()` loop. `SongSchema.duration` (default `0`) is no longer written after upload: `PUT /songs/update`, which the client called on every play to fill it in from the browser's measured length, was removed together with its caller. 92 of 93 songs already have one; "Love Me" doesn't. `FullScreen.jsx` shows the stored value, or "Unknown" if it's missing. Newly uploaded songs will show "Unknown" until `/add` computes the duration or `FullScreen` uses `AudioContext`'s live `duration`.

**Auth model**: JWT signed with `JWT_SECRET_KEY`, stored in a cookie named `token` (plus a separate non-httpOnly `user` cookie holding `{username, avatar}` JSON for the client to read directly). `decodeToken` middleware is applied only to routes that need a known user (playlists, contacts/chat, `PUT`/`DELETE /songs/:id/like`) — song/artist add/delete routes currently have no auth middleware at all.

### Frontend (`client/`)

Create React App, plain JS/JSX (no TypeScript), React Router v6, Socket.IO client. No Redux/Zustand/React Query — state is React Context + `useState`/`useRef` only.

- `src/App.js` — single entry point; wraps the whole tree in six nested context providers (`AlertState > AuthenticationState > SongState > AudioState > ArtistState > PlaylistState > ShareState`), then renders `Navbar`, `SideNav`, the route table, and always-mounted overlays (`BottomControls`, `FullScreen`, `ShareDialogue`, `PlaylistDialogue`). Only `/chat` is wrapped in `ProtectedRoute`; other "must be logged in" checks happen ad hoc inside context methods via `Cookies.get("token")`.
- `src/Context/{Alert,Artists,Audio,Authentication,Playlist,Share,Songs}/` — one Context + `*State.js` provider per domain. Every provider makes its own raw `fetch` calls directly against `process.env.REACT_APP_HOST` (no shared API client). `AudioState` is the largest and most central: it owns the actual `Audio` element, queue, play/pause/seek/shuffle/loop logic, and also reports plays (`SongState.updatePlays`, after 30 s of listening) back through `SongContext`.
- `src/Components/` — organized by feature/page (`Home`, `Artists`, `PlaylistPage`, `PlaylistDialogue`, `ChatApplication`, `ControlArea` (the persistent bottom player bar), `FullScreen` (expanded now-playing view), `SearchPage`, `SongDetailsPage`, `Authentication`, `Navbar`, `SideNav`, `Queue`, `LikedSongsPage`, `ShareDialgoue` (sic)).
- Auth/user sync between `Navbar` and `AuthenticationState` uses a manual `window.dispatchEvent(new Event("cookies"))` pub/sub hack rather than shared state, because the user's identity isn't centrally held in context.
- `react-beautiful-dnd` (used in `Queue.jsx` and `PlaylistDialogue/CurrPlaylist.jsx` for drag-to-reorder) is deprecated/unmaintained upstream.

### Real-time chat

Chat is entirely separate from the REST API's `ChatsRoute` (which only reads history/contacts) — live delivery goes through `websocket/chatWebsocket.js`. A `ChatSchema` document is keyed by `email`, not user id, and does double duty as both "a user's own chat log" and "an ad hoc contact record" depending on which code path created it — read both `ChatsRoute.js` and `chatWebsocket.js` together before changing message persistence, the logic is easy to break silently.

## Known Issues / Refactor Backlog

Captured from a full-codebase read on 2026-07-27, before any refactor work started. Verify an item still applies before acting on it — this list will drift as refactoring proceeds.

**Security / correctness (highest priority):**

- Auth cookie (`token`) is set with `httpOnly: false` (now in `Utils/authCookies.js`) — readable/stealable via JS, defeats the point of an httpOnly session cookie. Blocked on frontend work: four client files read the cookie directly (see backend backlog §4.0).
- `SongsRoute` and `ArtistsRoute` add/delete endpoints have no auth middleware — anyone can create/delete songs and artists without logging in. Four such endpoints remain (backend backlog #1); the bulk share-link endpoints in `UtilsRoute` were deleted in `28d072e`.
- **`POST /artists/add` always fails**: `ArtistSchema.shortenURL` is `required: true` but the handler never sets it, so every save throws a `ValidationError` (500). `SongsRoute`'s `PUT /update/songs/artists` has the same gap when creating artists. Planned fix: a shared `makeSlug` helper (see backend backlog, `28d072e` entry).
- ~~`SongsRoute.js`'s root `POST /` handler has no top-level `try/catch`; an invalid `userToken` crashes the server.~~ **Fixed (commit `95aedda`)**: all `SongsRoute` handlers use `asyncHandler`, and bad tokens are treated as anonymous. The other crash path, `ArtistsRoute`'s `DELETE /delete/songs`, was deleted in `350cdd1` along with the broken `PUT /update/artists/songs`.
- ~~`PUT /songs/update/playnlikes`~~ **Deleted (2026-12-22)**, replaced by `PUT`/`DELETE /songs/:id/like` and `POST /songs/:id/plays` (see "Likes" and "Plays" above, backend backlog #36). Remaining abuse gap: the 30-second rule is enforced by the browser, so a script can still add one play per listener per song every 30 minutes; rate limiting is still missing (see below).
- No rate limiting anywhere (login is brute-forceable), no CSRF protection despite cookie-based auth, no `helmet`.
- ~~The error-handling middleware in `index.js` is registered _before_ the routes.~~ **Fixed (commit `c573f44`)**: `middlewares/errorHandler.js` is now the last global middleware. Still open: `ChatsRoute` doesn't wrap its handlers in `asyncHandler` yet, so most of its async errors never reach `next(err)`, and its own per-router error middleware is still dead.
- `ChatsRoute.js` builds its router with `express()` (a full app instance) instead of `express.Router()`.
- Mongoose `ref` name mismatches: `ArtistSchema.songs[]` refs `"Songs"` (registered model is `"Song"`); `ChatSchema.user` refs `"Users"` (registered model is `"User"`) — `populate()` would silently fail if ever used.

**Repo hygiene:**

- ~~No `.gitignore` anywhere in the repo.~~ Fixed 2026-07-27: root `.gitignore` added (covers `.env`, `node_modules/`, `client/build/`, logs, OS/editor cruft). It only prevents _future_ accidental commits — it does not untrack anything already in git.
- `uploads/` (252 binary media files) is still committed to git (pre-existing, unaffected by the `.gitignore` addition).
  - ~~`client/.env` was deliberately re-tracked...~~ **Resolved 2026-07-27**: `scripts/sync-client-env.js` (see "Environment variables" above) now regenerates `client/.env` from `REACT_APP_*` vars in `process.env` on every `prestart`/`prebuild`, so the file no longer needs to be hand-maintained or committed. Rahul confirmed `REACT_APP_HOST` is set in the Render service's dashboard, so `client/.env` was `git rm --cached` and is now covered by `.gitignore`. It still exists on disk locally (regenerated, gitignored) — this is expected, not a leak.
  - `uploads/` being committed is still an open decision — not yet discussed with Rahul.
- ~~Self-ping keep-alive hack in `index.js`.~~ **Removed (commit `c573f44`)**, together with `POST /api/deviceDetails` and its client call. Don't re-add the self-ping. `GET /api/health` now exists (backend backlog #29): it returns **200** `{ success: true, db: "connected" }` or **503** `{ success: false, db: "disconnected" }`, based on `mongo.isConnected()` (`infra/database/mongoose.js`, which reads `mongoose.connection.readyState === 1`, the live state). It is registered before the routers and needs no login. Keeping Render's free tier awake is the job of an **external** uptime monitor calling this endpoint every 5–10 minutes, not of code in the app. Until one is set up, the server still sleeps after ~15 min idle and the next request is a cold start.

**Backend structure:**

- Controller/service/repository layering exists fully only for the user domain (commit `55f5787`). Songs has a validator and a service covering its three list endpoints (`/`, `/get/newrelease`, `/get/oldsongs`); the other four routers still keep all logic in route handlers.
- Pervasive `JSON.parse(JSON.stringify(doc))` instead of Mongoose `.lean()`/`.toObject()`.
- The "liked" marking loop is still copied in `/playlist/get/public` only. Use `songsService.markLiked` there (or move it to `Utils/` so `PlaylistRoute` doesn't depend on the songs service).
- **Dependencies**: `package.json` has `"overrides": { "mongodb": "6.22.0" }` (mongoose 8 pins the driver to `~6.20.0`). Remove it when upgrading to mongoose 9, which needs Node ≥ 20.19 and fixes the last two driver advisories.
- No centralized logger (raw `console.log`/`console.error` throughout), no request validation library (manual regex checks inline), inconsistent response shapes (`error` vs `message` fields vary by route).
- `shortid` package (used for slug generation in `SongsRoute` and `UtilsRoute`) is deprecated upstream. Replace it with a `crypto`-based `makeSlug` helper, not `nanoid` (current `nanoid` is ES-modules-only and this backend uses `require`).
- No tests, no CI.

**Frontend structure:**

- No API/service layer — raw `fetch` duplicated across every Context provider and some components directly (e.g. `ChatArea.jsx`, `ContactsArea.jsx`).
- No centralized user/auth state — components read `Cookies.get("token")`/`Cookies.get("user")` ad hoc; synced via a manual `window.dispatchEvent(new Event("cookies"))` hack in `Navbar.jsx`.
- ~~About 12 components duplicate an identical "read `.navbar` offsetHeight" `useEffect`; the `window.innerWidth < 1000` mobile breakpoint is hardcoded independently in 5+ files.~~ **Fixed**: `client/src/hooks/{useNavbarHeight,useIsMobile,useElementHeight}.js` replace all of these (commit `e8b4a35`) — see `docs/frontend-optimization-backlog.md` #7-9.

- `AudioState`'s context value is still a large object rebuilt every render with no `useMemo` — **deliberately deferred**, tracked as its own follow-up (not yet scheduled) since it touches every one of its ~11 exposed functions, not a quick fix. Every _other_ context provider (`Playlist`, `Share`, `Alert`, `Artist`, `Authentication`) is now memoized, and `SongCardXL`/`SongCardMedium` are wrapped in `React.memo` (commits `83e39d2`, `2052ec9`, `15c583e`) — but those cards (and anything else reading `AudioContext`) still re-render on any `AudioState` change (volume, queue, loop) until that provider itself is memoized.
- Commented-out dead code: `Seekbar.jsx`'s was removed during the seekbar rewrite (commit `32bfbed`). Still present: `SongDetailsPage.jsx`'s commented `<table>` block, `FullScreen.jsx`'s commented old loop UI (`SlLoop` — note the _import_ was already removed as dead in commit `15c583e`, just not the JSX block itself), and `HomePage.jsx`'s orphaned "Most Liked Song..." literal text.
- Inconsistent error/loading UX: a mix of `showAlert()`, raw `alert()`, and `console.log`, and loading states are just literal `"Loading..."` text with no shared component; no error boundaries anywhere.
- ~~`react-beautiful-dnd` is unmaintained~~ **Fixed**: swapped to the maintained, API-identical `@hello-pangea/dnd` fork and lazy-loaded it so it no longer ships in the main bundle unconditionally (commit `5862e5a`) — see `docs/frontend-optimization-backlog.md` #15.
- Media URLs are built by hand-concatenating `${host}/${path}` throughout instead of a shared helper; `AudioState` manually `.replace(/\\/g, "/")`s Windows-style paths coming from the backend, i.e. a backend path-format problem leaking into frontend code.
