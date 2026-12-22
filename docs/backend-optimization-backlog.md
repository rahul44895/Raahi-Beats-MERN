# Backend architecture & optimization backlog

## Context

Companion to `docs/frontend-optimization-backlog.md`. Rahul asked for the same treatment on the server side: a full read of the backend (`index.js`, `routes/`, `models/`, `middlewares/`, `websocket/`, `Utils/`) covering architecture, folder/code structure, optimization opportunities, how many services it actually provides, where SOLID principles could apply, and what gaps need filling.

Like the frontend doc, **this is an inventory to pick from, not a single change to implement.** The workflow is: review the list, pick one item (or a small cluster), implement it as its own scoped task with its own verification, and check it off here with a `~~strikethrough~~` and commit hash.

Findings are deduplicated against `CLAUDE.md`'s "Known Issues / Refactor Backlog" section — where an item already appears there, it's cross-referenced rather than restated, and in a few cases **escalated** because the read turned up a worse severity than originally recorded.

Drafted 2026-07-29 from a full-backend read. Verify an item still applies before acting on it.

---

## 1. Architecture as it stands

### Request path

_Updated 2026-12-20 after commit `c573f44`. The original 2026-07-29 diagram is kept below it for comparison._

```
client (CRA, REACT_APP_HOST = "<origin>/api")
   │
   ▼
index.js
   ├─ require("./config")              ← first line; loads dotenv + validates env
   ├─ express.json()
   ├─ cookieParser()
   ├─ cors(config.cors)                ← one allowlist, shared with chatWebsocket
   ├─ trust proxy 1                    ← production/staging only
   ├─ /api/uploads → express.static("uploads/")
   ├─ /api/users    → routes/UsersRoute.js
   ├─ /api/songs    → routes/SongsRoute.js
   ├─ /api/artists  → routes/ArtistsRoute.js
   ├─ /api/playlist → routes/PlaylistRoute.js
   ├─ /api/utils    → routes/UtilsRoute.js
   ├─ /api/chat     → routes/ChatsRoute.js
   ├─ chatWebsocket(server)            ← Socket.IO, namespace /api/chatnamespace; returns io
   ├─ /api/* (unmatched) → 404 JSON
   ├─ express.static("client/build")   ← runs unconditionally
   ├─ GET * → client/build/index.html
   ├─ errorHandler                     ← last middleware, so it is reachable
   └─ start(): await mongoose.connect → server.listen → SIGTERM/SIGINT handlers
                (connect failure ⇒ log + exit(1))
```

<details>
<summary>Original (2026-07-29)</summary>

```
index.js
   ├─ mongoose.connect(...)            ← fire-and-forget, .catch(console.log)
   ├─ express.json()
   ├─ cookieParser()
   ├─ cors(hardcoded origin allowlist)
   ├─ setInterval self-ping (15 min)   ← keep-alive hack in app code
   ├─ POST /api/deviceDetails          ← inline handler, console.logs IP + body
   ├─ error-handling middleware        ← registered BEFORE routes ⇒ catches nothing
   ├─ /api/uploads … /api/chat         ← routers
   ├─ chatWebsocket(server)
   ├─ if (NODE_ENV === production||staging) { }   ← empty block, dead
   ├─ express.static("client/build")
   └─ GET * → client/build/index.html  ← swallows unknown /api routes as HTML
```

</details>

### Layering

There is **one layer**. Every route handler is simultaneously the controller (parses `req`), the validator (inline `if`/regex), the service (business rules), the repository (Mongoose queries), the serializer (shapes the JSON), and the file-system janitor (`deleteFiles`). The README documents a `controllers/` folder that has never existed.

Consequences that show up concretely elsewhere in this document: nothing is unit-testable without booting Express and Mongo (§7), business rules are copy-pasted rather than shared (#21, #22), and response shapes drift per route because each handler invents its own (#27).

### Naming / structure inconsistencies

| Observed                                                                                                                                                                  | Problem                                                                                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `models/SongSchema.js` exports a **Model**, not a Schema; consumers then name the import `SongsSchema`                                                                    | The name lies twice over. `SongsSchema.find()` reads as if you're querying a schema.                                                                                                           |
| `Utils/` (capital U) vs `models/`, `routes/`, `middlewares/`, `scripts/`, `websocket/`                                                                                    | Case-sensitive on Linux (Render). Currently consistent at every call site, so it works — but it's a portability trap one careless `require("../utils/...")` away from a production-only crash. |
| `routes/ArtistsRoute.js`, `ChatsRoute.js` (plural) vs `SongsRoute.js`… actually also plural, vs `UsersRoute.js` plural, vs `PlaylistRoute.js`, `UtilsRoute.js` (singular) | Mixed plurality. Trivial, but it's the kind of thing a reviewer notices first.                                                                                                                 |
| `models/ContactsSchema.js` → `mongoose.model("Contact", …)`; `ChatSchema.js` → `"Chat"`                                                                                   | Model names singular, file names plural. Combined with the `ref` mismatches (#21, and `CLAUDE.md`'s ref-mismatch item) this is why nothing can `populate()`.                                   |
| No `config/`, no `services/`, no `controllers/`, no `repositories/`, no `validators/`, no `errors/`, no `tests/`                                                          | The whole missing middle of the app.                                                                                                                                                           |

---

## 2. Services inventory — how many services does this actually provide?

**Nine real service domains, plus two pseudo-domains**, spread across six route files with no 1:1 mapping between "domain" and "file".

| #   | Service domain                                                           | Lives in                                                                                                        | Notes                                                                                                                            |
| --- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **Identity & auth** — signup, login, logout, JWT issuance                | `routes/UsersRoute.js`, `middlewares/decodeToken.js`                                                            | Also owns avatar upload as a side effect of signup.                                                                              |
| 2   | **Song catalogue** — create, delete, search, update metadata             | `routes/SongsRoute.js`                                                                                          |                                                                                                                                  |
| 3   | **Discovery feeds** — new releases, 20+-year-old songs, top-scored songs | `routes/SongsRoute.js`                                                                                          | Same file as #2 but a genuinely separate concern: read-only, cacheable, identical for all anonymous users.                       |
| 4   | **Artist catalogue** — create, search, artist detail w/ songs            | `routes/ArtistsRoute.js`                                                                                        |                                                                                                                                  |
| 5   | **Engagement** — play counts, likes, per-user favourites                 | `PUT /songs/update/playnlikes` (one handler)                                                                    | One endpoint mutates 3 collections (Song, Artist, User) for 3 different verbs. The single biggest SRP violation in the codebase. |
| 6   | **Playlists** — CRUD, song add/remove, reorder, public/private           | `routes/PlaylistRoute.js`                                                                                       | The only domain with consistent ownership checks.                                                                                |
| 7   | **Media storage** — upload, on-disk layout, static serving, cleanup      | `middlewares/multer.js`, `middlewares/UserFileUpload.js`, `Utils/DeleteFile.js`, `express.static` in `index.js` | Storage backend is hardcoded to local disk in three places.                                                                      |
| 8   | **Share / short links** — slug generation for songs & artists            | `routes/UtilsRoute.js`                                                                                          |                                                                                                                                  |
| 9   | **Chat** — contacts CRUD, message history, live delivery                 | `routes/ChatsRoute.js` + `websocket/chatWebsocket.js`                                                           | Split across two paradigms (REST reads, WS writes) sharing one schema.                                                           |
| —   | _Telemetry_ (`POST /api/deviceDetails`)                                  | inline in `index.js`                                                                                            | Not a service, a `console.log`. See #5.                                                                                          |
| —   | _Admin / data migrations_                                                | scattered across `SongsRoute`, `ArtistsRoute`, `UtilsRoute`                                                     | HTTP endpoints doing one-off backfills. See §3.                                                                                  |

**Takeaway for restructuring:** if/when the layering work in #21 happens, the service boundaries are _not_ the current file boundaries. `SongsRoute.js` alone contains three of them (#2, #3, #5).

---

## 3. Endpoint inventory — consumed vs. orphaned

Cross-referenced all 30 backend routes against every `${host}/…` call in `client/src`. **Nine of the 30 are unreachable from the app** — and eight of those nine are both unauthenticated and destructive.

### Consumed by the client (21)

`POST /users/signup` · `POST /users/login` · `GET /users/logout` · `POST /songs` · `GET /songs/newrelease` · `GET /songs/oldsongs` (were `POST /songs/get/*` until 2026-12-22) · `POST /songs/likedSongs` · ~~`PUT /songs/update`~~ (deleted 2026-12-21) · ~~`PUT /songs/update/playnlikes`~~ (deleted 2026-12-22) · `PUT`/`DELETE /songs/:id/like` · `POST /songs/:id/plays` · `POST /artists/` · `POST /playlist/{add,get/public,get/private,update,delete,update/song}` · `POST /utils/share-link` · `GET /chat/get` · `POST /chat/add` · `POST /chat/get/messages` · `POST /deviceDetails`

### Orphaned — no client call site (9)

| Endpoint                                | Auth          | Blast radius if hit by a stranger                                                                |
| --------------------------------------- | ------------- | ------------------------------------------------------------------------------------------------ |
| `POST /songs/add`                       | **none**      | Writes arbitrary files to disk + DB rows.                                                        |
| ~~`DELETE /songs/delete`~~              | —             | **Deleted 2026-12-22.** Deleted any song **and `rm -rf`'d its parent directory**.                |
| ~~`PUT /songs/update/songs/artists`~~   | —             | **Deleted 2026-12-22.** One-off backfill: full-collection rewrite; created Artist docs.          |
| `POST /artists/add`                     | **none**      | Writes files + rewrites every Song's artist array.                                               |
| ~~`PUT /artists/update/artists/songs`~~ | —             | **Deleted in `350cdd1`.** Was a full-collection rewrite with a guaranteed `ReferenceError` (#2). |
| ~~`DELETE /artists/delete/songs`~~      | —             | **Deleted in `350cdd1`.** Wiped `songs: []` on every artist document, with no `try/catch`.       |
| ~~`POST /utils/short-link/songs`~~      | —             | **Deleted in `28d072e`.** Regenerated every song's share link, breaking all shared links.        |
| ~~`GET /utils/short-link/artists`~~     | —             | **Deleted in `28d072e`.** Same for artists, and a `GET`, so a crawler could trigger it.          |
| `DELETE /chat/delete`                   | `decodeToken` | Fine — properly authed and ownership-checked. Just unused.                                       |

The last one is the only benign entry. The other eight are the highest-priority items in this document (§4.1 #1).

---

## 4. The backlog

### 4.0 Progress log

**2026-07-29 — user domain extracted into layers** (commit `55f5787`). `routes/UsersRoute.js` went from a 184-line single-layer file to 30 lines of wiring, split into `controllers/user.controller.js` → `services/user.service.js` → `repositories/user.repository.js`, with `validators/user.validator.js` for input rules. Shared infrastructure introduced alongside it, reusable by the remaining five routers: `config/index.js` (#23), `errors/AppError.js`, `middlewares/asyncHandler.js` (#3), `middlewares/errorHandler.js` (#9), `Utils/authCookies.js`, `Utils/fileCleanup.js`.

Items **fully closed** by that work: #4 (JWT expiry), #7 (clearCookie attributes), #19 (login enumeration) — all three only ever applied to `UsersRoute.js`. Plus one bug not previously in this document:

- ~~**Auth cookies were issued with a boot-time `expires` date.**~~ **Fixed.** `cookieOptions` was a module-level `const` whose `expires: new Date(Date.now() + 24h)` evaluated once, when the module was first required at server start. Any process alive longer than a day then set cookies with a past expiry: the browser discarded them, so `/login` answered `success: true` while the user was never actually logged in. Since the 15-minute self-ping (#29) keeps Render alive indefinitely, this was live in production. Now uses `maxAge`, which the browser applies relative to receipt and so cannot go stale.

Items **advanced but not closed** — the pattern exists and is proven on one domain, five routers still to migrate: #3, #9, #13, #18, #23, #26, #27, #30.

Still **explicitly open** and deliberately excluded from that pass:

- **#4b (`httpOnly: true`) is blocked on frontend work.** Four client files read the cookie from JavaScript — `Cookies.get("token")` in `SongState.js`, `ProtectedRoute.jsx`, and `ChatApp.jsx` (×2), `Cookies.get("user")` in `Navbar.jsx`. Flipping the flag server-side alone would break authentication. Needs a paired change moving the client to read auth state from an endpoint.
- **Case-insensitive email.** `EMAIL_PATTERN` permits `[a-zA-Z]`, so mixed-case addresses already exist in the database. Normalizing to lowercase would stop matching those accounts and lock those users out, so `validators/user.validator.js` trims but deliberately does not change case. Fixing this properly needs a one-off migration plus a collation-aware unique index — worth a task of its own.
- **#15 (`Utils/DeleteFile.js`'s `else if` chain)** is unfixed. `Utils/fileCleanup.js` implements the correct field-agnostic behaviour, but only the user domain uses it; the song/artist routes still call the old helper and still orphan audio files. Merge the two when `SongsRoute` is migrated.

**2026-12-20 — `index.js` restructured** (commit `c573f44`). Rahul implemented this himself from review suggestions.

- MongoDB now connects inside an async `start()` **before** `server.listen`. If the connection fails, the server logs the error and exits with code 1 instead of serving requests with no database.
- Uses `mongoose.connect(uri, { dbName })` instead of joining strings into the URL, so a `MONGO_URI` with a query string (`?retryWrites=…`) or trailing slash no longer produces a broken URL.
- `middlewares/errorHandler.js` is mounted globally as the **last** middleware, replacing the inline `"Something broke!"` handler that was registered before the routes.
- Unmatched `/api/*` requests return a JSON 404 instead of `index.html` with a 200.
- Graceful shutdown: `SIGTERM`/`SIGINT` close Socket.IO (which also closes the HTTP server) and the Mongo connection, with a 10 s forced-exit fallback. `chatWebsocket()` now returns `io` for this.
- `index.js` and `chatWebsocket.js` read from `config` (port, DB, JWT secret, CORS) instead of `process.env`. Also removed an unused `ContactsSchema` import from `chatWebsocket.js`.
- The self-ping keep-alive and `POST /api/deviceDetails` (plus its `client/src/App.js` caller) are deleted.

Items **fully closed**: #5, #6, #24. Items **advanced**: #9, #14, #23. **Deferred by decision**: #29 (see that item).

**Deployment note:** with the self-ping gone, Render's free tier will now sleep the server after ~15 minutes idle, so the first request after that is a cold start. This is accepted for now; #29 tracks the proper fix.

**2026-12-20 — MongoDB connection moved to `infra/database/mongoose.js`** (commit `533b15e`). A `MongoDatabase` singleton with `connect()`/`disconnect()`. It logs connection errors, unexpected disconnects and reconnects, but not a deliberate shutdown or a failed first connection. `index.js` no longer requires `mongoose` directly. Shutdown now closes Socket.IO and the HTTP server first, then MongoDB, and ignores a second signal. If more databases are added (e.g. Redis for #31), give each its own file with the same `connect()`/`disconnect()` contract, plus an `infra/database/index.js` exposing `connectAll`/`disconnectAll`.

**2026-12-20 — `SongsRoute.js` made crash-safe** (commit `95aedda`). Rahul implemented this himself from review suggestions.

- All 9 handlers are wrapped in `asyncHandler` and their `try/catch` blocks are removed, so errors reach the global `errorHandler`. This includes the two handlers that had no `try/catch` at all (`POST /`, `PUT /update/songs/artists`).
- New `getOptionalUser(token)` helper. For the read-only endpoints (`/`, `/get/newrelease`, `/get/oldsongs`, `/likedSongs`), an invalid or expired `userToken`, or a token for a deleted user, now means "anonymous, no liked flags" instead of a 500 or a crash. This matters because tokens expire after 24 h since `55f5787`.
- `middlewares/errorHandler.js` now maps `JsonWebTokenError` (including `TokenExpiredError`) to **401**, for every router. In `SongsRoute` this affects `PUT /update/playnlikes`, where a login is genuinely required.
- `POST /add` no longer calls `Utils/DeleteFile.js`. A duplicate song now throws `badRequest`, so `errorHandler` deletes **both** uploaded files (previously the duplicate path deleted nothing).
- Reads the JWT secret from `config`; dead `allSongs()` removed.
- Smoke-tested with the database unreachable: `POST /` with a garbage token and `PUT /update/songs/artists` now return a JSON 500 and the process survives (both previously killed the server).

Items **advanced**: #3, #9, #14, #15, #22, #23. Still open in `SongsRoute`: nine 4xx responses are still built by hand with `res.status(...).json(...)`, and `DELETE /delete` still sends `message` instead of `error` (#27). Convert these when `SongsRoute` is split into layers (#30).

**2026-12-20 — `ArtistsRoute.js` made crash-safe; two endpoints and `DeleteFile.js` removed** (commit `350cdd1`). Rahul implemented this himself from review suggestions.

- **Deleted** `DELETE /artists/delete/songs`: no login required and no `try/catch`, so it was the last unprotected crash path from #3, and one request wiped every artist's song list. Also **deleted** `PUT /artists/update/artists/songs`, a one-off data fix with the broken `newSong` reference (#2). Neither had a client caller, and git history keeps the code if a script version is ever needed.
- `POST /` and `POST /add` are wrapped in `asyncHandler`. `/add` now throws `badRequest` (missing name or image) and `conflict` (duplicate → **409**, replacing "201 + `success: false`"), and `errorHandler` deletes the uploaded image.
- `Utils/DeleteFile.js` is deleted; it had no users left. All upload cleanup now goes through `errorHandler` → `Utils/fileCleanup.js`.
- User input is escaped before being used in `$regex`, in both `ArtistsRoute` and `SongsRoute`, so a search containing `(` no longer causes a 500. The artist and song duplicate checks in `/add` now match the **whole** name, case-insensitively: previously adding "Ali" was rejected if "Alisha" existed. `shortenURL` stays an exact match. `escapeRegex` is still defined in both route files; move it to `Utils/` when a third file needs it.
- `countOfArtists` is converted to a number before being passed to `.limit()`.
- Fixed a `CLAUDE.md` formatting bug from `f5a3cb2`: Prettier had turned a struck-through `~~~12 components` item into an empty code block.

Items **closed**: #2, #3, #15. Items **advanced**: #1 (2 of the 8 unauthenticated write endpoints deleted), #9.

**2026-12-21 — `PlaylistRoute.js` made crash-safe; `decodeToken` fixed** (commit `962368a`). Rahul implemented this himself from review suggestions.

- All 6 handlers are wrapped in `asyncHandler`. Ownership checks are a single query on `{ _id, user }`, so someone else's playlist returns **404** (previously **401**, which means "not logged in"). `/delete` is one `findOneAndDelete({ _id, user })`.
- `/get/public` uses `getOptionalUser` (a copy of `SongsRoute`'s), so an expired or invalid `userToken` no longer turns a public playlist into a 401. `/get/private` uses `req.user` from `decodeToken` instead of re-verifying `userToken`.
- Both read endpoints look the user up **once per request**; previously they verified the token and fetched the user **once per song**.
- A song deleted from the database is skipped instead of crashing the playlist page, and a deleted account (with a still-valid cookie) doesn't crash `/get/private`.
- A user with **no playlists** gets `200` with an empty list. Previously it was a 400, which the client showed as "Error fetching the songs".
- `/update` rejects a lower `playedCount` with `badRequest` instead of a silent `console.log`. The duplicate-song **409** still sends `message` (not `error`), because `PlaylistState.js` shows `data.message` for every `/update` response; switch both sides together.
- `public` from the request body is renamed to `isPublic` (reserved word in strict mode).
- `middlewares/decodeToken.js` reads `config.jwt.secret` and no longer calls `dotenv` itself. `next()` moved out of the `try`, so a later synchronous error can't be misreported as "Invalid Token". Smoke-tested with no, garbage, expired and valid cookies: 401, 401, 401, and pass-through with `req.user` set.
- A `config/index.js` change that would have made `REACT_APP_HOST` and `REACT_APP_SUBSERVICE_ECOMMERCE` required for the **backend** to boot was reverted before commit. The backend never reads them, and a missing one on Render would have stopped the server from starting.

Items **closed**: #23. Items **advanced**: #9, #22. Still open: `getOptionalUser` is copied in `SongsRoute.js` and `PlaylistRoute.js` (move it to `Utils/`); `/add` still validates with a hand-written loop and returns 200; `decodeToken`'s 401 responses have no `success` field.

**2026-12-21 — `UtilsRoute.js` made crash-safe; bulk short-link endpoints removed** (commit `28d072e`). Rahul implemented this himself from review suggestions.

- `POST /share-link` (the only endpoint the client uses) is wrapped in `asyncHandler` and throws `badRequest` / `notFound` (404 for a missing song, was 400). The client only checks `data.success`, so this is safe for it.
- **Deleted** `POST /short-link/songs` and `GET /short-link/artists`: one-off backfills that needed no login and gave every song/artist a new random share link, breaking every link ever shared. The `GET` could be triggered by a crawler, a prefetch or a chat link preview. `shortenURL` is `required: true` on both schemas, so new records can't be created without one and the backfill is no longer needed.
- Smoke-tested without a database: `POST /share-link` with `{}` → 400 JSON; both removed paths → the JSON 404 from `index.js`.

Items **advanced**: #1 (4 of the 8 unauthenticated endpoints now deleted), #9 (only `ChatsRoute` left).

**2026-12-21 — Dependabot pass on both lockfiles** (commits `a2f16c2`, `95d2c30`, `bc016f6`, `c86c660`).

- Backend: `mongoose` ^8.24.15, `npm audit fix` (express, body-parser, proxy-addr, the socket.io stack, jws and others), `multer` 1.4.5-lts.1 → ^2.5.0 plus `fileSize`/`files` limits on the song and artist upload middleware, `uuid` replaced by `crypto.randomUUID`, and the unused direct `mongodb` dependency dropped. `npm audit` missed the multer alerts because the `-lts.1` prerelease tag falls outside its semver range matching.
- `package.json` has `"overrides": { "mongodb": "6.22.0" }` to clear the driver's timeout advisory, because mongoose 8 pins `~6.20.0`. **Remove it when upgrading to mongoose 9.**
- Still open: two driver advisories (SRV redirect, OIDC) that are fixed only in driver 7.8+, which means mongoose 9 (driver `~7.9`). That needs Node ≥ 20.19, and local is 20.13.1. Upgrade Node (22 LTS also clears `lint-staged@17`'s engine warning), set `engines.node` for Render, then upgrade mongoose as its own change.
- Client: `npm audit fix` took it from 110 to 70 vulnerable packages. The only runtime package still flagged is `react-router(-dom)`, which is fixed only in v7.18.3+. The rest is `react-scripts` build tooling that needs a move off CRA.

**2026-12-21 — `POST /songs` paginated and N+1 removed** (commit `f7c6fa6`). Rahul implemented this himself from review suggestions.

- `page`/`limit` query params (default 50, max 500; anything that isn't a positive integer → 400), stable sort `{ title: 1, _id: 1 }`. The response is `{ success, total, songs, hasMore }`, where `total` is the overall match count from `countDocuments`, run in parallel.
- Artists are joined with one `aggregate` + `$lookup` (`localField: "artists._id"`, `pipeline: [{ $project: { name: 1, shortenURL: 1 } }]`). Measured on a 50-song page: 129 sequential queries / ~2.5 s → 1 query / ~60–180 ms. The artist fields were narrowed to what the client reads (`_id`, `name`, `shortenURL` for `/artists/:shortenURL` links). The embedded `song.artists` copies can't replace the join: all 229 lack `shortenURL`. **Accepted trade-off:** `$lookup` doesn't keep the stored artist order within a song.
- The search `_id` branch is now cast with `new mongoose.Types.ObjectId(search)`, since aggregation doesn't cast types the way `find()` does.
- **Client not updated yet** (frontend backlog #19): Home "All Songs" and search show only the first 50 results until it is.

Items **advanced**: #20, #21, #13 (`POST /songs` no longer uses the JSON deep-clone).

**2026-12-21 — `optionalAuth` middleware; songs list moved into a validator + service.** Rahul implemented this himself from review suggestions.

- `middlewares/decodeToken.js` now exports `{ decodeToken, optionalAuth }`, and all three importers destructure it. `optionalAuth` reads the `token` cookie, falling back to `req.body.userToken` because the client doesn't send credentials cross-origin in dev. It sets `req.optionalUser` (lean user or `null`) and never rejects. It's applied to `POST /songs`, `/songs/get/newrelease`, `/songs/get/oldsongs`, `/songs/likedSongs` and `/playlist/get/public`. Both copies of `getOptionalUser` are deleted. It deliberately loads the full user (not just `favourites`) so future routes can reuse it.
- `escapeRegex` moved to `Utils/utilities.js` (one copy, used by `SongsRoute`, `ArtistsRoute` and the songs service).
- `POST /songs` → `validators/songs.validator.js` (`validateQuery`) → `services/songs/songs.service.js` (`list`, with private `#buildSearchFilter` and `#markLiked`, the latter using a `Set` of liked IDs). The validator now rejects a non-string `search` (`search[]=x`, repeated `search`) with 400; that used to be a 500 from `escapeRegex` calling `.replace` on an array.
- Verified against the database through the real routers and `errorHandler`: pagination, order and artist shape match the previous version; search by `_id`/`shortenURL`/text; liked flags correct for no token, body token, cookie, invalid token and deleted user on all five optional-auth endpoints; `decodeToken` routes (`/playlist/get/private`, `GET /chat/get`) still return 401 without a valid cookie; and all the 400 cases.

Items **advanced**: #22 (`getOptionalUser` done, `.some()` loops remain in 4 handlers), #30 (songs domain started).

**2026-12-21 — `/get/newrelease` and `/get/oldsongs` moved onto `songsService.list`.** Rahul implemented this himself from review suggestions.

- `list()` now takes `{ user, page = 1, limit = 10, search, sort = { title: 1, _id: -1 }, filter = {} }`. It builds one `match` from the search filter spread with `filter`, and uses it for both `$match` and `countDocuments`, so `total`/`hasMore` always agree with the returned page.
- `/get/newrelease`: `limit: 10`, `sort: { releaseDate: -1, _id: -1 }`. `/get/oldsongs`: the same, plus `filter: { releaseDate: { $lte: <20 years ago> } }`. Both drop their per-artist `findById` loops (#21), their JSON deep-clone (#13) and their `.some()` liked loops (#22).
- Response changes, checked against the client: both now return `{ success, total, songs, hasMore }` (previously `{ total, songs }`). `total` is the overall match count (93 / 14) instead of the 10 returned, and artists are narrowed to `{ _id, name, shortenURL }`. `newReleaseFunc`/`oldReleaseFunc` in `SongState.js` read only `data.songs`, and nothing on the client reads other artist fields from a song.
- The new `_id` tiebreaker changes which songs make the top 10 when several share a `releaseDate` at the cut-off. The old `releaseDate`-only sort picked among them arbitrarily, so this is the fix, not a regression.
- Verified against the database: same 10 as `find().sort({ releaseDate: -1, _id: -1 }).limit(10)`, all of `/get/oldsongs` older than 20 years, liked flags correct, and `POST /songs` pagination unchanged (50 + 43, 93 unique). Calling `list()` without `page` or a non-empty `sort` is now safe: it previously failed with `$skip: NaN` and an empty `$sort`.
- Default sort changed from `{ title: 1, _id: 1 }` to `{ title: 1, _id: -1 }`. This only affects songs with identical titles and keeps pagination stable; noted in case it wasn't intended.

Items **advanced**: #21, #22, #13, #30.

**2026-12-21 — `GET /api/health` added; `PUT /songs/update` removed.** Rahul implemented this himself from review suggestions.

- `GET /api/health` in `index.js`, registered before the routers with no login. It returns **200** `{ success: true, db: "connected" }` or **503** `{ success: false, db: "disconnected" }`. It uses a new synchronous `isConnected()` on the `MongoDatabase` singleton that reads `mongoose.connection.readyState === 1`. The first draft used the private `#connected` flag (set once, never cleared) behind an `async` method, whose Promise is always truthy, so it reported healthy with the database down. Verified across the database states: before connecting 503, connected 200, after disconnecting 503.
- A temporary self-ping was drafted alongside it and **dropped before commit** (it sent `POST` to a `GET` route, had no `.catch`, and pinged production from every environment). Keeping the server awake is left to an external monitor, per #29.
- **Deleted** `PUT /songs/update` and its only caller. `AudioState.play()` called it on every play, through `SongState.updateSong`, to save the browser-measured `duration`. Anyone could call it and set any song's duration, and by now it only rewrote values that already existed (92 of 93 songs have a duration). Client and server changes are in the same commit, so no deployed client calls the missing route. Consequence: `duration` is no longer filled in after upload. "Love Me" and future uploads show "Unknown" in `FullScreen` until `/songs/add` computes it (e.g. `music-metadata`; check its module format first, as with `nanoid`) or `FullScreen` reads `AudioContext`'s live `duration`.

Items **closed**: #29 (an external monitor still needs to be configured). Items **advanced**: #1 (one less unauthenticated write endpoint).

**2026-12-21 — Projection in `list()`; `/likedSongs` rewritten.** Rahul implemented this himself from review suggestions.

- `songsService.list()` gained a `$project` stage (after `$limit`, before `$lookup`) that keeps only `title, artists, album, releaseDate, duration, filePath, coverImage, shortenURL, playCount` and `_id`. Dropped: `likes`, `comments`, `ratings`, `genre`, `__v` and other fields the client doesn't read. Page 1 of `POST /songs` went from 37.1 KB to 30.7 KB. Genre search still works, because `$match` runs before the projection. A first draft used `-1` values, which `$project` treats as _include_; fixed to an inclusion list.
- `#markLiked` is now the public `markLiked(songs, user)` and returns the array.
- `POST /songs/likedSongs`, public half (`data.songs`, "Top 10 Liked Songs"): one aggregate. It computes the score, runs `$sort { score: -1, _id: -1 }` → `$limit 10`, then the same `$project` + `$lookup` as `list()`, then `$sort { title: 1, _id: -1 }`, and calls `markLiked`. The JSON deep clone, the per-artist `findById` loop and the `.some()` loop are gone. The `_id` tiebreaker on the score sort keeps the top 10 from changing between requests when scores tie.
- Logged-in half (`data.userLiked`): `songsService.list({ user, limit: 500, filter: { _id: { $in: songFavouriteIds } } })`. Favourites are filtered to `category === "Song"` first, so artist IDs no longer go into the `$in`. Users with more than 500 liked songs get only the first 500 (accepted for now).
- Response changes: artists in both lists are `{ _id, name, shortenURL }` instead of full artist documents, and songs carry only the projected fields. The client (`LikedSongsPage.jsx`) reads `result.songs` and `result.userLiked` and renders the same cards as Home.
- Verified against the database through the real router: anonymous, logged in and bad token all return 200. Logged in: liked flags 5 of 5 in the top 10, `userLiked` 7 of 7 in title order, all `liked: true`. The top 10 is the same set as an independent score-sorted aggregate, sorted by title. Two bugs were caught in review before commit: a leftover `findById` loop that overwrote the narrowed artists, and a merged `{ title, _id, score }` sort that picked the top 10 alphabetically.

Items **advanced**: #21 (only `ArtistsRoute` still loops), #22 (only `/playlist/get/public` keeps its own loop), #13, #30.

**2026-12-21 — `/likedSongs` queries moved into the service.** Rahul implemented this himself from review suggestions.

- `songsService.popular({ user })` (the score-ranked top 10, liked flags applied) and `songsService.likedByUser({ user })` (wraps `list()` with the favourites `$in` filter; throws `badRequest` without a user). Both return arrays; the route only assembles `{ songs, userLiked }`.
- Two bugs caught in review before commit: the service calls weren't awaited (the response went out with `data: {}` while the queries kept running, an unhandled-rejection risk), and the two methods returned different shapes (an array vs `list()`'s `{ total, songs, hasMore }`), which left `data.songs` undefined and would have made `userLiked.map` throw on the client.
- Verified against the database: the response is the same as `fc608cc` for anonymous, logged-in and bad-token callers.
- Also in this commit, a frontend fix: `LikedSongsPage`'s background video no longer has `onError={() => alert(...)}`. With `<source media>`, a source that doesn't match the viewport fires `error` on that `<source>`, and React passes it up to the `<video>`'s `onError`. Below 1000 px wide (every phone, or desktop with DevTools docked) the page showed "Some error occured" while the portrait video played normally.

Items **advanced**: #30.

**2026-12-21 — Like/unlike endpoints; like logic removed from `/update/playnlikes` (#36 steps 1 and 3 for likes).** Rahul implemented this himself from review suggestions.

- `PUT /api/songs/:id/like` and `DELETE /api/songs/:id/like`, behind `decodeToken`. The route checks `mongoose.isValidObjectId` (400) and calls `songsService.handleLikeAndUnlike({ id, userId, action })`, which 404s a missing song, updates the user with a state-guarded `updateOne` (`$ne` + `$push` / match + `$pull`), and only on `modifiedCount === 1` runs `$inc` on `song.likes` and one `updateMany` `$inc` on the artists' `likedCount` (unlike guarded by `$gt: 0`). Responds 204.
- Bugs caught in review before commit: a doubled `/songs/songs` path, `req.query` instead of `req.params`, checking `findOneAndUpdate`'s return against `1`, `in` instead of `$in` (a CastError after favourites had changed), no response sent, unlike using `$ne` and later `$push`, `.lean` without `()`, `updateOne` called without a filter, and the `$gt: 0` guard on a field artists don't have.
- Verified against the database (test data restored): like twice → +1 once, no duplicate favourite; unlike twice → −1 once, never negative; both artists updated; invalid id 400, missing song 404, no login 401 with nothing changed. Rahul also tested it in the browser while logged in.
- `/update/playnlikes` no longer reads `likeCount`: an old-style `{ likeCount: 100000 }` now changes nothing. It still counts plays, with the remaining problems listed in #36 (verified: with a bad token, artists' `playedCount` is saved before the 401 while the song's `playCount` is not).
- Client: `SongState.updateLikeAndUnlike({ songID, like })` (`credentials: "include"`, `response.ok` check, returns a boolean) replaces `updatePlayDetails({ likeCount })` in `SongCardXL`, `SongCardMedium` and `FullScreen`, through the shared `handleOnClickLikeUnlikeUpdate` helper (optimistic flip, revert on failure). `updatePlayDetails` now sends only `{ songID, user, playCount }`. The client build compiles with no warnings.

Items **advanced**: #36 (likes done; `/plays` next), #11, #12, #1 (like writes now require login), #30.

**2026-12-22 — `POST /songs/:id/plays`; `/update/playnlikes` deleted (#36 done).** Rahul implemented this himself from review suggestions.

- `POST /api/songs/:id/plays` with `optionalAuth` → `songsService.recordPlay({ id, user, listener })`. Listener = user id, or `req.ip` when logged out. 400 invalid id, 404 missing song (checked before anything is written), 204 otherwise.
- New `models/PlaySchema.js`: `{ song, listener, createdAt }`, unique `{ song, listener }` index, TTL `expires: 1800`. Insert first; `11000` = already counted in the window. Then `Promise.all` of `$inc` on the song, `updateMany` on its artists and `updateOne` on the user. Counters failing after the insert lose that play rather than double-count (chosen).
- Client: `AudioState.play()` counts listening per play-through in local variables in the `timeupdate` listener, ignores seeks, and calls `SongState.updatePlays` once at `Math.min(30, duration * 0.9)` s (the 0.9 lets songs shorter than ~33 s count, since `timeupdate` granularity means the counter never reaches the full duration). `updatePlays` is fire-and-forget with no alerts.
- Deleted `PUT /songs/update/playnlikes` and `SongState.updatePlayDetails`, plus the now-unused JWT imports in `SongsRoute.js`.
- Bugs caught in review before commit: `find()` returning `[]` (truthy) so nothing was ever counted, no play row written, an un-awaited `song.updateOne`, an array passed as the `updateMany` filter, `expiresAfterSeconds` (not a Mongoose option, so no TTL), no unique index, the listener check reversed (`req.ip || userId` always picked the IP), `SongsSchema.updateOne({ $inc })` without a filter (incremented the **first song in the collection**, caught only by testing with a different song), and `Play.syncIndexes()` at module load (un-awaited; crashed the process when Atlas was slow).
- Verified against the database (data restored): first play +1 on the requested song, its artists and the user; repeat from the same listener changes nothing; logged-in and anonymous listeners counted separately; 400/404 correct; indexes are only `_id`, the TTL index and the unique pair. Browser test through Claude in Chrome (logged in): skip at 9.6 s → no request; 40 s → one POST at ~30.3 s (204); seek to 96% → none; pause 19.4 s → POST at ~31 s of listening (~50.5 s wall clock); replay → POST 204 but no second `Play` row, so no second count. No `playnlikes` requests, no alerts. Those test plays were left in the counters (no pre-test snapshot).
- Not covered: abuse by calling the API directly (the 30-second rule lives in the browser). The duplicate check limits it to one count per listener per song per 30 min; rate limiting and a device ID are still open.

Items **closed**: #36, #11 (all play/like counters are `$inc`), #12. Items **advanced**: #1 (no unauthenticated like writes left), #30.

**2026-12-22 — Admin-only catalogue writes (`requireRole`); #1 closed.** Rahul implemented this himself from review suggestions.

- New `requireRole(role)` in `middlewares/decodeToken.js` and a `forbidden` (403) helper in `errors/AppError.js`. It runs after `decodeToken`, loads `{ role }` for `req.user` with `.lean()`, and throws 401 (user deleted) or 403 (wrong role). It is wrapped in `asyncHandler`: without it, Express 4 ignores the rejected Promise, the request hangs and the unhandled rejection exits the process. A missing `role` argument throws at startup.
- Applied to `POST /songs/add`, `DELETE /songs/delete`, `PUT /songs/update/songs/artists` and `POST /artists/add`, always before `upload.fields` so rejected requests never write files. No client code calls these endpoints.
- No user was an admin (all 16 had `role: "user"`), so the test account was set to `admin` directly in the database. There is no API for granting roles, by design.
- `POST /songs/add`: `req.files?.…?.[0]?.path` (a non-multipart request used to crash on `req.files["coverImage"]`), then 400s for a missing title, cover image or audio file, checked before any query. `SongSchema.coverImage` is now `required` (checked first: all 93 songs have one; the client assumes a cover exists and `AudioState` would throw on `null`). `playCount`, `likes`, `comments` and `ratings` are no longer read from the request body; schema defaults apply.
- Bugs caught in review before commit: `requireRole` not imported (the server wouldn't start), a factory taking `{ userId, role }` but called as `requireRole("admin")`, an un-awaited `findById` (every request would have been 403), and a missing-title check that only moved the `TypeError` further down.
- Verified against the database: on all four endpoints, no login → 401 and a regular user → 403. On `/songs/add`, a deleted user → 401, and an admin gets 400 for no files, no title, no cover or no audio, with every uploaded file deleted by `errorHandler`. On `/artists/add`, an admin with no files → 400. Song and artist counts were unchanged (93 / 128). Admin requests to the delete and backfill endpoints were deliberately not sent.
- Still open: `/artists/add` fails at save because `shortenURL` is never set (the `makeSlug` fix below), and #37.

Items **closed**: #1.

**2026-12-22 — `POST /artists/add` sets `shortenURL`.** Rahul implemented this himself from review suggestions.

- The handler now builds `shortenURL` as `<name with non-alphanumerics → "-">/<shortid>`, matching the existing artist and song slugs and the client's `/artists/:artistName/:artistID` route. `shortid` was imported (it was used without being required at first, which made every valid request a 500).
- Verified end to end as admin with a throwaway artist: 201 with `shortenURL` and avatar stored; the same name again → 409; the test artist, its image and folder were removed afterwards (artists 128 → 128). Linking existing songs to a new artist was not exercised (no real songs were modified).
- Still open: songs are updated and saved _before_ `artist.save()` (save the artist first; 0 dangling references found today), loading every song to find matches (one `updateMany` with `arrayFilters` would do it), and `PUT /songs/update/songs/artists` still creates artists without a `shortenURL`. `shortid` stays for now; see #38 for the plan to retire it.

**2026-12-22 — `/artists/add` save order; list reads become `GET`; two admin endpoints deleted.** Rahul implemented this himself from review suggestions.

- `POST /artists/add`: checks name and image first (400; building the regex before the check turned a missing name into a 500, caught in review), saves the artist, then links songs with one `SongsSchema.updateMany` using `arrayFilters` (`artists.$[a]._id`, name matched with an anchored, escaped, case-insensitive regex), then sets `artist.songs` from a `find` and saves again. A failure can no longer leave songs pointing at an unsaved artist, and it no longer loads and saves every song. Response `artist.songs` now matches the database.
- **Deleted** `PUT /songs/update/songs/artists`: a one-off backfill from `5aebe67` (artist pages) that rewrote every song's embedded artist ids by exact name. Its parallel lookups could create the same missing artist twice, existing artists never got the song in their `songs`, new artists got `avatar: "undefined"` and (until fixed in review) no `shortenURL`. 0 songs point to a missing artist today, so it had nothing left to do.
- **Deleted** `DELETE /songs/delete` (no client caller). There is now no API to delete a song; see #1 for where a future one belongs.
- `POST /songs/get/newrelease` → **`GET /songs/newrelease`**, `POST /songs/get/oldsongs` → **`GET /songs/oldsongs`** (#28). `SongState` calls them with `credentials: "include"` and no body or `Content-Type` (so no preflight cross-origin); `optionalAuth` reads the cookie. Unused `fs` import removed.
- Verified against the database: `/artists/add` with throwaway songs and artist → no name 400, create 201 (both test songs linked, another artist on the same song untouched, `artist.songs` equal in DB and response), duplicate 409, cleanup back to 93 songs / 128 artists. Both GETs: anonymous, with the cookie (liked flags match the user's favourites) and with a bad cookie → 200; CORS preflight from `localhost:3000` → 204 with credentials; old `POST /get/*`, `DELETE /delete` and `PUT /update/songs/artists` → 404. Client build with `CI=true`: compiled, no warnings.

Items **advanced**: #28 (two of the `POST` reads), #38 (no code path creates an artist without a slug now).

**Bug found while reviewing (fixed 2026-12-22, see above): `POST /artists/add` always fails.** `ArtistSchema.shortenURL` is `required: true`, but `/artists/add` never sets it, so every save throws a Mongoose `ValidationError` (now a generic 500). It predates this refactor; the deleted `GET /short-link/artists` was probably the workaround. `SongsRoute`'s `PUT /update/songs/artists` has the same problem when it creates an artist. Planned fix: a shared `Utils/slug.js` `makeSlug(name)` using Node's `crypto` (`randomBytes(6).toString("base64url")`), used by every place that creates a song or artist. That also removes the deprecated `shortid` dependency. (Not `nanoid`: its current major version only supports ES modules, and this backend uses `require`.)

**2026-12-22 — Retry the initial MongoDB connection (backoff + jitter).** Rahul implemented this himself from review suggestions, after a transient `MongoNetworkError: connect ETIMEDOUT` to one Atlas host made `start()` exit and nodemon wait for a file change.

- `MongoDatabase.connect()` (`infra/database/mongoose.js`) loops up to `db.maxAttempts` (5) times with `serverSelectionTimeoutMS: 10000`. Between attempts: `mongoose.disconnect()`, then a full-jitter wait of `random(0, min(capMs, baseMs * 2^attempt))` (`baseMs` 1000, `capMs` 30000; new keys in `config.db`). Only `MongoNetworkError` / `MongooseServerSelectionError` / `MongoServerSelectionError` are retried; anything else (bad auth, `MongoParseError`) throws at once. The last error is rethrown, so `start()` still logs it and exits 1, and on Render the platform restarts the service.
- Bugs caught in review on the way: a `setTimeout`-based retry let `connect()` resolve before connecting (the server would listen with no database, and the final failure became an unhandled rejection); a loop without `return` after success never yielded to the event loop and froze the process on every normal start; an attempt counter that was never incremented retried forever; and `this.disconnect()` between attempts set `#closing` for good, silencing the "MongoDB disconnected" warning.
- Verified: normal start against Atlas connects on attempt 1 and returns; a wrong password rejects immediately with `MongoServerError: bad auth`, no retries; an unreachable host (`10.255.255.1`) makes 5 attempts with growing random waits (0.4 s, 3.7 s, 6.4 s, 14.6 s) and rejects with the real `MongooseServerSelectionError` after 76 s.
- Possible follow-ups (optional): "equal jitter" (`cap/2 + random(cap/2)`) to guarantee a minimum wait; the `connection.on("error")` handler also logs each failed attempt, so it could log only once connected.

**2026-12-23 — Ids as public identifiers; `GET` for song and artist reads; artists service.** Rahul implemented this himself from review suggestions.

- **Artists:** new `services/artists/artists.service.js`. `POST /artists` → `GET /artists` (`validateQuery`, `list()` aggregate: `$match` → score → `$sort { score: -1, name: 1, _id: -1 }` → page → `{ _id, name, avatar }`), always an array. New `GET /artists/:id` (400/404) replaces the "exactly one match returns an object with songs" branch and its N+1 `findById` loops.
- **Songs:** `POST /songs` → `GET /songs`. New `GET /songs/:id` via `songsService.getSong` (`list({ limit: 1, filter: { _id } })`), registered after the fixed paths. `shortenURL` dropped from `list()`'s `$project`.
- **Client:** routes `/song/:id` and `/artists/:artistID`; every song/artist link uses `_id`. New `SongState.getSongById` and `ArtistState.fetchArtistDetails`; `ParticularArtist` and `SongDetailsPage` use them. `fetchSongs` builds its URL with `URLSearchParams`. `fetchArtists` sends `limit` (default 50) as a query parameter.
- **Share links:** `POST /utils/share-link` returns `song/<id>`, validates the id (400, including operator objects like `{ "$gt": "" }`) and uses `SongSchema.exists`. It no longer generates and saves a `shortenURL`.
- Bugs caught in review on the way: `$match` on a string `_id` in `aggregate` (no casting, always empty); `aggregate` results returned as an array where the page expected an object (black page); artist-page songs missing `filePath` (play crashed in `AudioState`); a syntax error left in `songs.service.js` (server wouldn't boot); `GET /songs/:id` registered before `/newrelease`/`/oldsongs` (both returned 400); a missing `notFound` import; a `play()` that fetched every song before playing (reverted).
- Verified against the database: `GET /songs` 50 of 93 with `hasMore`, `?limit=500` 93, search, `page=0` → 400, old `POST /songs` → 404; `GET /songs/:id` 200 with every field the page uses, 404, 400; `/newrelease` and `/oldsongs` 200; `GET /artists` 50 of 128, `?limit=500` 128, search; `GET /artists/:id` 200 with 16 full songs (one dangling id in the artist's `songs` is skipped by `$lookup`), 404, 400; share-link 200/404/400. Client build with `CI=true`: compiled, no warnings.

Items **advanced**: #28, #38 (step 1 done). Still open: see #38's "Still open on the new detail endpoints", and frontend #20 ("All artists" shows 50 of 128).

### 4.1 Tier 0 — crash vectors & security (do these first)

1. ~~**Lock down or delete the eight unauthenticated write endpoints in §3.**~~ **Closed (2026-12-22):** the last four now use `decodeToken, requireRole("admin")`; see the progress log.
   `UserSchema` already has `role: { enum: ["user","admin"], default: "user" }` — **and nothing in the codebase ever reads it.** The field was added and forgotten. Fix is two-part: (a) add a `requireRole("admin")` middleware that builds on `decodeToken`; (b) move the four _migration_ endpoints (`songs/update/songs/artists`, `artists/update/artists/songs`, `artists/delete/songs`, `utils/short-link/*`) out of the HTTP surface entirely into `scripts/` CLI one-offs — they are backfills, not API operations, and `GET /utils/short-link/artists` being a `GET` means it is one prefetch away from destroying every share link in production.
   _Broader than `CLAUDE.md`'s existing "SongsRoute and ArtistsRoute add/delete have no auth" line — that entry undercounts by six endpoints and misses the `GET`-triggers-destruction case._
   **Advanced in `350cdd1`:** `PUT /artists/update/artists/songs` and `DELETE /artists/delete/songs` were deleted outright rather than moved to `scripts/`. `POST /utils/short-link/songs` and `GET /utils/short-link/artists` were deleted in `28d072e`. **Four remain:** `POST /songs/add`, `DELETE /songs/delete`, `PUT /songs/update/songs/artists`, `POST /artists/add`. All still need no login. **2026-12-22:** all four got `requireRole("admin")`; then `DELETE /songs/delete` and `PUT /songs/update/songs/artists` were deleted. A song delete, if needed again, goes in `scripts/` and must also remove the upload folder and the id from favourites, artists' `songs` and playlists.

2. ~~**Fix the guaranteed `ReferenceError` in `ArtistsRoute.js:177`.**~~ **Closed in `350cdd1`:** the endpoint was deleted. Original note: The `else` branch of `PUT /update/artists/songs` references `newSong._id` — a variable that does not exist in that scope or any enclosing one. Any request reaching that branch (artist `_id` embedded in a song but no matching Artist doc) throws. Currently masked only by the endpoint being orphaned.

3. ~~**Add `try/catch` to the three handlers that have none — this is a remote crash, not a 500.**~~ **Closed:** two fixed in `95aedda`, and the third endpoint was deleted in `350cdd1`. Original note: `POST /songs` (`SongsRoute.js:129`), `PUT /songs/update/songs/artists` (`SongsRoute.js:492`), and `DELETE /artists/delete/songs` (`ArtistsRoute.js:192`). Express 4 does not catch async handler rejections, and Node ≥15 terminates the process on an unhandled rejection by default. So `POST /api/songs` with a malformed `userToken` — or a valid token for a since-deleted user, which makes `user.favourites` throw on `null` — **takes the whole server down**, dropping every active Socket.IO chat connection with it. One unauthenticated request, full outage.
   _`CLAUDE.md` records this as "will throw inside JWT.verify uncaught". Escalating: the consequence is process death, not a failed request._ The durable fix is an `asyncHandler` wrapper (or `express-async-errors`) applied uniformly, not three hand-written `try/catch` blocks.
   **Two of three fixed in `95aedda`:** every `SongsRoute.js` handler is wrapped in `asyncHandler`, and bad tokens on the read endpoints are treated as anonymous. `DELETE /artists/delete/songs` was deleted in `350cdd1`, and `ArtistsRoute` is now fully wrapped. `PlaylistRoute`, `ChatsRoute` and `UtilsRoute` still aren't wrapped (tracked under #9).

4. **Give the JWT an expiry.** `JWT.sign({ userID: user._id }, JWT_SECRET_KEY)` in both `/signup` and `/login` sets no `expiresIn`, so every token ever issued is valid **forever**. The 24-hour `cookieOptions.expires` only controls how long the _browser_ volunteers to send it — a copied token never stops working. Add `expiresIn`, and pair with #4b.
   4b. **`httpOnly: false` on the `token` cookie** (already in `CLAUDE.md`) is what makes #4 exploitable: any XSS reads the token, and that token is then a permanent credential. These two are one task, not two.

5. ~~**`POST /api/deviceDetails` is an open, unauthenticated, unbounded log-write endpoint.**~~ **Fixed in `c573f44`:** treated as debug scaffolding. Deleted both the endpoint and the `useEffect` in `client/src/App.js` that called it. Original note: It `console.log`s `req.ip` and the entire request body on every call. Three problems: it is a log-flooding / log-injection vector for anyone who finds it; it records user IPs (PII) with no retention policy or consent; and `req.ip` is wrong anyway because `app.set("trust proxy", …)` is never called, so behind Render's proxy every request logs the proxy's address. Decide whether this is a real telemetry feature (→ authenticate it, validate the body, rate-limit it, give it a real sink) or debug scaffolding (→ delete it, and the `App.js` call site).

6. ~~**`app.set("trust proxy", 1)`.**~~ **Fixed in `c573f44`:** set only when `config.isProdLike`, since local dev has no proxy in front of the app. Unblocks #8. Original note: Needed before _any_ IP-based rate limiting (#8) can work, and before `req.ip` or `secure`-cookie detection is trustworthy on Render. Cheap, and it unblocks other items.

7. **Fix `res.clearCookie` in `/logout`.** `res.clearCookie("token")` / `("user")` pass no options, but the cookies were _set_ with `secure: true, sameSite: "none"` in production. A browser will not clear a cookie whose attributes don't match, so **logout can silently fail in production while appearing to succeed** (the client-side state clears, the credential doesn't). Pass the same `cookieOptions` minus `expires`.

8. **Add `helmet`, `express-rate-limit`, and CSRF protection.** Already in `CLAUDE.md`; restating for ordering only — rate-limiting login is the single highest-value item here (`/login` is currently unlimited-attempt brute-forceable against bcrypt, which also makes it a cheap CPU-exhaustion vector). Depends on #6 to identify clients correctly.

9. **Move the error-handling middleware below the routes, and make handlers actually reach it.** Already in `CLAUDE.md`. Note the dependency: this is worth little until #3's `asyncHandler` exists, since without it rejections never reach `next(err)` at all. Do #3 first, then this, then delete the two dead per-router error middlewares in `UsersRoute.js:173` and `ChatsRoute.js:136`.
   **Advanced in `c573f44`:** the `index.js` half is done. `middlewares/errorHandler.js` is now the last global middleware, and the inline handler is gone. Still open: only `ChatsRoute` doesn't use `asyncHandler` yet, so its async errors still mostly never reach `next(err)`. `SongsRoute` was done in `95aedda`, `ArtistsRoute` in `350cdd1`, `PlaylistRoute` in `962368a`, `UtilsRoute` in `28d072e`. `ChatsRoute.js:136`'s own error middleware is still there and still dead. (`UsersRoute.js`'s old one was already replaced by `errorHandler` in `55f5787`.)

10. **Harden the chat websocket.** `chatWebsocket.js:28`'s `JWT.verify` sits outside any `try/catch` inside an `async` socket handler — an invalid token is an unhandled rejection, i.e. another process-kill path (same mechanism as #3). Alongside it: `contact.save()` at line 93 is **not awaited** (silent lost write + another unhandled-rejection source); there is **no `disconnect` handler at all**, so `ChatSchema.socketID` rows go stale forever and messages get emitted into dead socket IDs; and `data.receiverEmail` is never validated against a real user, so anyone can spray messages at arbitrary strings and create unbounded `ChatSchema` documents. Convert `register` into a proper `io.use()` handshake-auth middleware rather than a post-connection event.

### 4.2 Tier 1 — small, isolated, high-impact

11. **Replace read-modify-write counters with atomic `$inc`.** `PUT /songs/update/playnlikes` does `song.playCount += 1; await song.save()`, and the same for `artist.playedCount`, `artist.likedCount`, `user.plays`. Two listeners hitting play concurrently → one increment lost. This is the hottest write path in the app (fires on every play). `updateOne({_id}, {$inc: {playCount: 1}})` fixes it and removes a full document read+write per call.

12. **Make liking idempotent.** Same handler: `song.likes += likeCount` is a separate non-atomic step from the `favourites.push`, with a `.some()` guard on the array but none on the counter — so a double-click increments `likes` twice while adding one favourite. Use `$addToSet` / `$pull` on `favourites` and derive or guard `likes` from the actual result. Ties to #11; likely the same task.

13. **Swap `JSON.parse(JSON.stringify(doc))` for `.lean()`.** In `CLAUDE.md` as "pervasive". Concrete count: **13 occurrences** — `SongsRoute` 6, `PlaylistRoute` 4, `ArtistsRoute` 3 (two of them inside a `Promise.all` map, i.e. once per song). `.lean()` skips Mongoose document hydration entirely rather than building full documents and then throwing them away — cheaper on both CPU and allocation. Mechanical, safe, testable one file at a time.

14. **Delete the dead code.** ~~`allSongs()` (`SongsRoute.js:521`) is defined and only referenced from a commented-out call.~~ (deleted in `95aedda`) ~~The empty `if (NODE_ENV === "production" || "staging") { }` block (`index.js:78-82`)~~ (deleted in `c573f44`; the `express.static`/`app.get("*")` lines stay unconditional, because nobody has confirmed `NODE_ENV` is set on Render). `PlaylistSchema.js:28-43`'s commented-out embedded-song fields. `chatWebsocket.js:121-126`'s commented offline-notice block.

15. ~~**Fix the `else if` bug in `Utils/DeleteFile.js`.**~~ **Closed in `350cdd1`:** `DeleteFile.js` is deleted, and all upload cleanup goes through `errorHandler` → `Utils/fileCleanup.js`. Original note: `deleteFiles` chains `if (coverImage) … else if (filePath) … else if (artistImage)`. `POST /songs/add` uploads **both** `coverImage` and `filePath`; on failure only the cover image is deleted and the (much larger) audio file is orphaned on disk permanently. Should be three independent `if`s — or better, iterate `Object.values(files).flat()` and stop enumerating field names at all.
    **Song side fixed in `95aedda`:** `POST /songs/add` no longer uses `DeleteFile.js`; `errorHandler` cleans up with `Utils/fileCleanup.js`, which deletes every uploaded file. `ArtistsRoute.js` is now the **only** remaining user of `DeleteFile.js`. Once it's migrated the same way, delete `Utils/DeleteFile.js`.

16. **Add the missing indexes.** Queried-but-unindexed fields: `SongSchema.shortenURL` (exact-match lookup at `SongsRoute.js:143` — the share-link resolution path), `ArtistSchema.name` and `ArtistSchema.shortenURL` (nothing on that schema is indexed at all), `PlaylistSchema.user` and `.public` (every playlist read filters on one or both), `ContactsSchema.user` (every contacts read). Also: `SongSchema.artists.name` is regex-searched and cannot use a b-tree index regardless — that one needs a text index or a different search strategy (#22).

17. **Fix the `POST /artists/` response-shape switch.** When the query matches exactly one artist, the handler returns `artists` as a **single object**; otherwise an **array** (`ArtistsRoute.js:116-119`). The same field, two types, decided by result count. This is why the frontend needed array-vs-single-object branching (see the frontend backlog #12, which collapsed the _client_ side of it — the server still emits both shapes). Always return an array; adjust the one or two call sites.

18. **Fix the signup validation order.** `username.length`, `email.match`, `password.match` are called before any existence check, so `POST /users/signup` with a missing field throws `TypeError: Cannot read properties of undefined` → caught → **500 with a "please retry" message for what is plainly a 400 client error**. Related, same handler: the duplicate-email lookup happens _after_ `bcrypt.hashSync` (10 salt rounds of CPU burned to then reject the request), and a race past that check surfaces as a raw Mongo `E11000` → generic 500 rather than the intended 409.

19. **Stop leaking account existence at `/login`.** `404 "User not found."` vs `400 "Password is incorrect."` lets anyone enumerate which emails are registered. Return one indistinguishable `401` for both. (Skipping bcrypt entirely when the user is missing also leaks the same information via response timing — compare against a dummy hash.)

20. **Add pagination and hard result caps.** `POST /songs` and `POST /artists/` both run an unbounded `find()` and serialize the entire collection; `POST /utils/short-link/songs` loads every song and saves each one in a sequential loop. Fine at college-project scale, a cliff at any other. Add `limit`/`skip` with a server-enforced maximum.
    **Advanced in `f7c6fa6`:** `POST /songs` is paginated (see the progress log). `POST /artists/` is still unbounded. Reuse the same pattern: parse `page`/`limit` with `Number`, require `Number.isInteger` and ≥ 1, cap the limit, sort with an `_id` tiebreaker, and return `total` + `hasMore`. Worth extracting a shared `parsePagination(req.query)` helper when the second endpoint gets it.

### 4.3 Tier 2 — medium effort, mostly mechanical

21. **Kill the N+1 artist lookups.** The exact same block —

    ```js
    currSong.artists = await Promise.all(
      currSong.artists.map(async (a) => ArtistSchema.findById(a._id))
    );
    ```

    — appears **five times** (`SongsRoute.js` ×4, `ArtistsRoute.js` ×1, plus a nested variant inside `ArtistsRoute`'s single-artist branch that is N+1 _within_ an N+1). For a 50-song response with 2 artists each that's 100 round trips to Mongo to rebuild data that could be one `$in` query, or zero queries if the embedded `{_id, name}` pairs were trusted (they exist precisely so this wouldn't be necessary), or a `populate()` if the `ref` names weren't broken (`ArtistSchema.songs` refs `"Songs"` but the model is `"Song"` — see `CLAUDE.md`'s ref-mismatch item). Recommended order: fix the `ref` names first, then decide between `populate()` and a single batched `$in` + in-memory map.
    **Advanced in `f7c6fa6`:** `POST /songs` now uses `aggregate` + `$lookup` (1 query, ~60–180 ms vs ~2.5 s). Measured alternatives on the same page: a batched `$in` + `Map` was ~95 ms (2 queries; it keeps artist order, needs no ObjectId casting and leaves the `find()` chain untouched), and `populate("artists._id")` was rejected because it nests each artist under `_id` and changes the response shape. `/get/newrelease` and `/get/oldsongs` now go through the same `songsService.list` (2026-12-21). `/likedSongs` moved onto `$lookup` too (2026-12-21). The remaining site (`ArtistsRoute`) still does per-artist `findById` and can take the same `$lookup` with the `{ name, shortenURL }` projection. Note that SongSchema's `ref: "Artist"` is correct; the ref mismatch only affects `ArtistSchema.songs` and `ChatSchema.user`.

22. **Extract the duplicated "liked status" enrichment.** Verbatim in `SongsRoute.js` ×4 and `PlaylistRoute.js` ×2 — decode `userToken`, `findById` the user, `.some()` over `favourites`. `POST /songs/likedSongs` does the _whole thing twice in one handler_ (lines 325 and 350), including two identical `JWT.verify` + `findById` calls for the same user in the same request. Extract to one `enrichWithLikes(docs, userId)` helper. `CLAUDE.md` lists this as duplication between two routes; the real count is six sites.
    **Further advanced in `962368a`:** `PlaylistRoute.js`'s two copies now look the user up once per request (not once per song), and `/get/public` uses `getOptionalUser`. The `.some()` loop over `favourites` is still copied in both read endpoints, and `getOptionalUser` itself is copied in two route files; one shared `enrichWithLikes(songs, user)` plus a `Utils/getOptionalUser.js` would finish this item.
    **Advanced in `95aedda`:** in `SongsRoute.js`, the token-decoding and user-lookup half now goes through one `getOptionalUser(token)` helper, and `/likedSongs` fetches the user only once. The `.some()` over `favourites` loop is still copied in 4 handlers, and `PlaylistRoute.js` still has its own copies. `getOptionalUser` is the natural starting point for the shared `enrichWithLikes`, or for the `attachUser` middleware in §6 (ISP).
    **How `enrichWithLikes` should work** (reviewed 2026-12-21 against `POST /songs`):
    - Build a `Set` of the user's liked song IDs once (`favourites.filter(f => f.category === "Song").map(f => String(f._id))`), then do one `set.has(String(song._id))` per song. That replaces the current `.some()` + `.equals()` per song, which is songs × favourites comparisons.
    - `getOptionalUser` loads the **whole** user document (password hash included) just to read `favourites`. Project it: `findById(userID, "favourites").lean()`.
    - Turn `getOptionalUser` into an `optionalAuth` middleware that reads the cookie and sets `req.user` (or `null`), so handlers stop reading `req.body.userToken`. This is the prerequisite for #28 (POST → GET) and #4b (`httpOnly`).
    - The longer-term redesign is #35.
      **Advanced (2026-12-21):** the user-lookup half is done. `optionalAuth` replaces both `getOptionalUser` copies, and `songs.service.js`'s `#markLiked` implements the `Set` lookup for `POST /songs`. `/get/newrelease` and `/get/oldsongs` now use `#markLiked` through `songsService.list`.
      **Further advanced (2026-12-21):** `markLiked` is public, and both halves of `/likedSongs` use it. Only `/playlist/get/public` keeps its own `.some()` loop; switch it over, ideally after moving `markLiked` to `Utils/` so `PlaylistRoute` doesn't depend on the songs service.

23. ~~**Introduce a config module with fail-fast validation.**~~ **Closed in `962368a`:** no file outside `config/index.js` reads `process.env.JWT_SECRET_KEY` any more (`decodeToken.js` and `PlaylistRoute.js` were the last two). Original note: `process.env.JWT_SECRET_KEY` is read at _module load_ in `SongsRoute`, `PlaylistRoute`, `decodeToken`, and `chatWebsocket` — which works today only because `require("dotenv").config()` happens to sit on `index.js:5`, two lines above the first route `require`. Reorder those two lines and every JWT operation silently starts signing with `undefined`. A `config/index.js` that loads dotenv, asserts `MONGO_URI` / `JWT_SECRET_KEY` / `PORT` are present, throws at boot if not, and exports frozen values removes both the ordering hazard and the "server runs, auth is broken" failure mode. Also the natural home for the CORS allowlist (#24) and the hardcoded `raahi-beats-mern` DB name.
    **Advanced:** `config/index.js` exists (`55f5787`). As of `c573f44`, `index.js` and `chatWebsocket.js` read from it, and the DB name moved into it. Two files still read `process.env.JWT_SECRET_KEY` when they load: `middlewares/decodeToken.js:3` and `routes/PlaylistRoute.js:8` (`SongsRoute.js` switched to `config` in `95aedda`). These are safe today only because `index.js` requires `config` first; switch them to `config.jwt.secret` as each file is touched.

24. ~~**Consolidate the CORS allowlist.**~~ **Fixed in `c573f44`:** there is now one list in `config.cors`, used by both `index.js` and `chatWebsocket.js`. The home network IPs stay hardcoded in config **by decision**; reading them from a `CORS_ORIGINS` env var is deferred. Original note: Two hardcoded lists — `index.js:20-29` and `chatWebsocket.js:11-21` — that have **already drifted** (`http://192.168.1.6:3000` and `192.168.29.135:3000` appear in one but only the former in the other). Both contain personal LAN IPs. Move to config (#23), read from env.

25. **Add structured logging.** **44** raw `console.log`/`console.error` calls across the backend, with no request correlation, no levels, and several logging full error objects next to user data (`PlaylistRoute.js:219` logs `{user: req.user, error}`). `pino` + a request-id middleware. Note `PlaylistRoute.js:52`'s bare `console.log(query)` on every private-playlist read, and `PlaylistRoute.js:150`'s `console.log("Given Playlist count is less than the actual one.")` — that one is swallowing what should be a 400.

26. **Introduce a validation layer.** Every handler validates by hand: inline regexes, `if (!x) return res.status(400)`, and `PlaylistRoute.js:16`'s `for (let [key, value] of Object.entries(requiredFields))` loop — an ad-hoc validator implemented once, for one route. Adopt `zod` (or `express-validator`) and declare schemas per endpoint. Prerequisite for #18 and for consistent error shapes (#27).

27. **Normalize response shapes.** Currently four different conventions coexist: `{success, error}`, `{success, message}`, `{error}` alone (`PlaylistRoute.js:131`), `{message, playlist}` with no `success` (`PlaylistRoute.js:180`), and `res.send(artists)` returning a bare array (`ArtistsRoute.js:198`). `POST /artists/add` even returns **`201` with `success: false`** for a duplicate. Pick one envelope, define an `AppError` class with a status code, and let the (now-reachable, #9) central error handler do the formatting.

28. **Convert the mutating reads from `POST` to `GET`.** `POST /songs`, `POST /songs/get/newrelease`, `POST /songs/get/oldsongs`, `POST /songs/likedSongs`, `POST /artists/`, `POST /playlist/get/*` are all pure reads sent as `POST` — because they pass `userToken` in the _body_. The token is already in an httpOnly-able cookie; `decodeToken` (or the optional variant from §6/ISP) can read it from there, freeing these to be `GET`s that browsers, CDNs, and `ETag`/`Cache-Control` can actually cache (#30). Touches the frontend too, so it's a coordinated change.

    **Advanced (2026-12-22):** `/songs/get/newrelease` and `/songs/get/oldsongs` are now `GET /songs/newrelease` and `GET /songs/oldsongs`, called with `credentials: "include"` so `optionalAuth` reads the cookie.

    **Advanced (2026-12-23):** `POST /songs` → `GET /songs`, `POST /artists` → `GET /artists`, plus new `GET /songs/:id` and `GET /artists/:id`. Still `POST`: `/songs/likedSongs`, `/playlist/get/*`. Once those move, `optionalAuth`'s `req.body.userToken` fallback can be removed.
    Pairs naturally with #35: once `liked` flags leave the song responses, those responses are identical for every user and can be cached outright.

29. ~~**Add a real health endpoint and fix the self-ping.**~~ **Closed (2026-12-21):** `GET /api/health` reports `readyState` as 200/503 (see the progress log). **Remaining, outside the code:** point an external uptime monitor (UptimeRobot, cron-job.org, Better Stack) at `https://raahi-beats-mern.onrender.com/api/health` every 5–10 minutes. That keeps the free tier awake and alerts on a 503. Original note: The `setInterval` keep-alive (`index.js:35`) hits `/`, which serves `index.html` — it proves nothing about Mongo or the app. Add `GET /api/health` that checks `mongoose.connection.readyState`, and move the keep-alive out of application code into an external cron/uptime monitor (already flagged in `CLAUDE.md` as a hosting hack baked into app code). Note it also currently pings the **hardcoded production URL from every environment**, including localhost.
    **Half done, rest deferred by decision (2026-12-20):** the self-ping was deleted in `c573f44`. Rahul chose **not** to add `/api/health` yet. Until it exists and an external monitor calls it, Render's free tier will sleep the server after about 15 minutes idle, and the next visitor waits through a cold start.

### 4.4 Tier 3 — structural, needs design first

30. **Introduce controller → service → repository layering.** The headline item, and the one everything in §6 depends on. Suggested shape, one domain at a time (start with Playlists — smallest, cleanest, already has ownership checks):

    ```
    routes/playlist.routes.js        → HTTP wiring + validation middleware only
    controllers/playlist.controller  → req/res translation, no business logic
    services/playlist.service.js     → rules, ownership, orchestration
    repositories/playlist.repo.js    → all Mongoose calls, returns plain objects
    ```

    Do **not** attempt all six domains in one pass. Each domain migrated is independently valuable, and the first one establishes the pattern for the rest.
    **Progress:** users done (`55f5787`). Songs started (2026-12-21): `POST /songs` goes through `validators/songs.validator.js` → `services/songs/songs.service.js`, and `/get/newrelease` and `/get/oldsongs` call the same `list()` with their own `sort`/`filter`. Not yet done for songs: a `controllers/` file (the handler is still inline in `SongsRoute.js`), a repository (the service imports `SongsSchema`/`ArtistSchema` and calls `aggregate`/`countDocuments` directly), and the other 6 song endpoints. **Decide on one convention before the next domain:** the user domain uses flat, singular files exporting functions (`services/user.service.js`), while songs uses a subfolder, plural names and a class singleton (`services/songs/songs.service.js`).

31. **Add caching to the discovery feeds.** `newrelease`, `oldsongs`, and `likedSongs`' anonymous half return byte-identical payloads to every unauthenticated caller, recomputed (with the N+1 from #21) on every single request. An in-process TTL cache is a ~15-line change with a large payoff; `Cache-Control` + `ETag` is better still but needs #28 first.

32. **Move media off the local disk.** `uploads/` on Render is an **ephemeral filesystem — every redeploy wipes every user avatar and every uploaded song.** The 252 committed binaries in git (`CLAUDE.md`, repo hygiene) are effectively the only reason the app still has content. This is the one item on this list that is losing data today. Design work needed: pick a store (S3/R2/Cloudinary), define a `StorageAdapter` interface (§6 DIP), migrate existing files, keep the DB storing keys rather than paths. Related smaller cleanup: the backend writes **Windows-style backslash paths** into `filePath`, which is why `AudioState.js` has to `.replace(/\\/g, "/")` on the client and why `SongsRoute.js:282` does `filePath.lastIndexOf("\\")` — a `path.posix` normalization at write time fixes both ends. Also add `Cache-Control: max-age` to the `express.static` mount (audio is currently re-validated on every play) and `express.static`'s `fallthrough: false` so a missing file 404s as JSON instead of falling through to the SPA catch-all.

33. **Redesign chat persistence.** Every message is written **twice** — once into the sender's `ChatSchema` doc and once into the receiver's (`chatWebsocket.js:65-119`) — as an unbounded array inside a single document. Two consequences: storage doubles and the two copies can silently diverge (only one of the two writes is awaited, #10); and each doc grows without limit toward the **16 MB BSON ceiling**, at which point that user's chat simply stops working forever. Compounding it, `POST /chat/get/messages` loads a user's _entire_ message array into memory and filters in JS, with no pagination. Correct shape is a separate `Message` collection with `{conversationId, senderId, body, createdAt}`, indexed on `{conversationId, createdAt}`, paginated. `CLAUDE.md` warns to read `ChatsRoute.js` and `chatWebsocket.js` together before touching this — that warning stands; this is the highest-risk item in the document.

34. **Add a test suite and CI.** Zero tests today; both `package.json`s have placeholder `test` scripts. Recommended entry point: `jest` + `supertest` + `mongodb-memory-server`, and write the _first_ tests as regression tests for Tier 0 — e.g. "`POST /api/songs` with a garbage `userToken` returns 400 and the process survives" (#3), "logout clears the cookie with production attributes" (#7), "`playnlikes` under 10 concurrent calls increments exactly 10" (#11). That way the test suite arrives already earning its keep. Then a GitHub Actions workflow running `prettier --check` + tests on PR.

35. **Separate per-user "liked" state from catalogue responses.** Today every song response is personalised: the server decodes the caller's token and stamps `liked: true` on matching songs. That ties a shared, cacheable catalogue to one user. It forces these reads to be `POST` (#28), and it's why the client's `allSongsCache` can show the previous user's likes after a login switch. The usual design splits the two:
    - **Catalogue responses carry no user state.** Song, artist and playlist lists are identical for everyone, so they can be `GET` and cached by the browser or a CDN (#28, #31).
    - **Liked state is a small separate request.** Either `GET /api/songs/liked-ids`, which returns all of the user's liked song IDs (loaded once after login), or a batch check like Spotify's `GET /me/tracks/contains?ids=a,b,c` → `[true, false, true]`.
    - **The client keeps a liked-ID `Set`** in context. Each card checks `likedIds.has(song._id)`. Liking updates the set immediately and reverts if the request fails. This needs a paired frontend change; add it to the frontend backlog when this is picked up.
    - **Only if likes ever grow large:** move `User.favourites` (an unbounded embedded array, loaded in full with the user and counted toward the 16 MB document limit) into a `likes` collection, `{ userId, songId, createdAt }` with a unique index on `(userId, songId)`. Liking becomes one insert or delete, which also fixes #12's double-count, and checking a page becomes `find({ userId, songId: { $in: pageIds } })`, independent of how many songs the user has liked. At this project's scale the embedded array is acceptable. The first three bullets matter more.
    - Order: #22 (Set lookup, `optionalAuth`) → #28 (cookie auth, GET) → this.

36. ~~Replace `PUT /songs/update/playnlikes` with separate like and play endpoints.~~ **Done (2026-12-22):** steps 1–3 are implemented and `/update/playnlikes` is deleted (likes in the 2026-12-21 entry, plays in the 2026-12-22 entry of §4.0). Step 4 and the **future scope** below are not built. Planned 2026-12-21; covers #11 and #12 and the like/play part of #1. Problems in today's handler:
    - **Likes take any number from the client.** `artist.likedCount += Number(likeCount)` runs and saves _before_ the token is verified, so `{ likeCount: 100000, user: "x" }` adds 100,000 to every artist on the song and only then fails on the bad token.
    - **Likes aren't idempotent.** Liking twice adds 2 to `song.likes` but stores one favourite; unliking a song never liked subtracts 1.
    - **Plays are anonymous and unlimited**, and the client reports them the moment playback starts (`AudioState.js`), so skipping through songs or a script inflates counts.
    - **Every counter is read-modify-write** (`+=` then `save()`), so concurrent requests lose updates, and artists are loaded and saved one by one.

    How large services handle it: likes are user state behind auth with idempotent `PUT`/`DELETE` (Spotify's `PUT /me/tracks`), and the client never sends a number. Plays are events the client reports only after real listening (Spotify counts a stream after 30 s); the server records the event, and counts are deduplicated, filtered for abuse and aggregated later, so public counts lag. Fetching song details and recording a play are never one call: a `GET` with side effects gets triggered by prefetching, link previews and retries, and can't be cached. So the proposed `GET /song/:id/play` is rejected; the client already has what it needs to play from the listing.

    Plan, sized for this app (no queue):
    1. **`PUT /songs/:id/like` and `DELETE /songs/:id/like`**, behind `decodeToken`. `User.updateOne({ _id: req.user, "favourites._id": { $ne: songId } }, { $push: { favourites: { _id: songId, category: "Song" } } })`; only if `modifiedCount === 1`, `$inc: { likes: 1 }` on the song and `updateMany` `$inc: { likedCount: 1 }` on its artists. Unlike mirrors it with `$pull` and `-1`. Double-clicks and retries change nothing.
    2. **`POST /songs/:id/plays`**, with `optionalAuth`. The client calls it after 30 s of playback, or on `ended` for shorter songs. Deduplicate with a small `plays` collection: a unique index on `{ song, listener, window }` (listener = user ID, or IP when anonymous) plus a TTL index; a duplicate-key error means "already counted". Then `$inc` `song.playCount`, the artists' `playedCount` (one `updateMany`) and `user.plays`. Return `204`.
    3. **Delete `/update/playnlikes`** in the same commit that switches the client (`SongState.updatePlayDetails` and its callers in `AudioState.js`, `FullScreen.jsx`, `SongCardXL.jsx`, `SongCardMedium.jsx`), so no deployed client calls a missing route.
    4. **Later, if counts matter:** keep the `plays` rows and aggregate counts on a schedule instead of incrementing per request.

    **Future scope (decided 2026-12-22: not now, the project is too small to need them):**
    - **Device ID for deduplication.** Today the listener is the user id, or `req.ip` when logged out. Two known gaps: a play made logged out and then again after logging in (within 30 min) counts twice, and logged-out listeners behind one IP (same Wi-Fi or carrier NAT) block each other. Fix: in `/plays`, set a `did` cookie with `crypto.randomUUID()` if missing (`httpOnly`, ~1 year, same `secure`/`sameSite` as the auth cookie) and deduplicate on `{ song, listener: deviceId }` regardless of login, still crediting `user.plays` when logged in. Clearing cookies resets it; pair with rate limiting.
    - **Redis write-behind buffering**, only if play writes ever become a measurable load. Keep `recordPlay`'s signature so the route doesn't change. Dedup with `SET seen:<song>:<listener> 1 NX EX 1800` (replacing the `Play` collection); buffer with `HINCRBY` per song and per user; flush on a schedule. Pitfalls to design for: (1) _read then reset to 0 loses increments_ that arrive in between, so flush by `RENAME plays:pending plays:flush:<ts>` (or subtract exactly what was flushed with `HINCRBY -n`); (2) _Redis dying before a flush loses the buffer_, so either accept losing up to one interval (counts are approximate everywhere) or enable AOF `appendfsync everysec`, or use Streams with `XACK` if every play must count; (3) _Mongo written but the key not cleared_ double-counts, so choose: clear first (may lose) or write first (may double); losing is the usual choice for play counts; (4) with several instances, take a lock (`SET flush-lock 1 NX EX 60`) so only one flushes, and flush in the SIGTERM handler so deploys don't strand counts. Apply each flush with one `bulkWrite` (song `playCount`, artists' `playedCount` summed from each song's artists, user `plays`). If Redis is down, fall back to direct `$inc` with a short timeout.

37. **Remove empty upload folders after a rejected upload.** Found 2026-12-22. Multer's `destination` creates `uploads/songs/<title>/` (or `uploads/songs/untitled/` with no title) before the handler runs. When the request is rejected, `errorHandler` → `Utils/fileCleanup.js` deletes the uploaded files but leaves the folder. Fix: after deleting a file, remove its parent folder if it's now empty (`fs.promises.rmdir` ignoring `ENOTEMPTY`/`ENOENT`), only under `uploads/`. Becomes moot if media moves off local disk (#32).

38. **Use ids as public identifiers; make short links a separate, optional collection.** Planned 2026-12-22 (Rahul's proposal). Today `shortenURL` (`Name/<shortid>`, generated at creation for every song and artist and `required` on artists) does two jobs at once: it is the public identifier in URLs, and the share code. Split them:
    1. **Look resources up by id.** Canonical URLs use the MongoDB `_id` (Spotify: `open.spotify.com/artist/<id>`; YouTube: `watch?v=<id>`), optionally with a cosmetic name segment (`/artists/arijit-singh/<id>`) that is never used for lookup, so renames don't break links. ObjectIds aren't secret; they only reveal the creation time.
    2. **Short links, if needed at all, live in their own collection and are created on share:** `{ code, targetType: "song" | "artist" | "playlist", targetId, createdBy, createdAt, clicks }`. Store the target, not a full URL, so client routes can change. Unique index on `code` (generate with `crypto.randomBytes(…).toString("base64url")`, retry on duplicate-key); an index on `{ targetType, targetId }` to return the existing code for a resource (unless one code per share is wanted for attribution). Resolve with `GET /s/:code` → look up → `302` to the canonical URL; a deleted target gets a friendly "no longer available" page.
    3. **Question whether short links are needed.** An id URL is already short enough to share (Spotify's share links are just that). The separate collection mainly pays off for click counts or links that can expire or be revoked, so it can come later and on top of id URLs.
    4. **Migration (the hard part).** `shortenURL` is used by the client routes (`/artists/:artistName/:artistID`, `song/:shortenURL`), the exact-match `shortenURL` term in `songsService`'s search filter, `UtilsRoute`'s `share-link`, and the `/artists` search. Links already shared use those codes, so keep them resolvable: either keep `shortenURL` as a read-only legacy lookup, or copy existing values into the short-link collection as legacy codes. Then switch the client to id URLs, then stop generating `shortenURL` and drop `required` from `ArtistSchema`.
    5. **Until then:** replace `shortid` (deprecated upstream) with one shared `Utils/slug.js` `makeSlug(name)` using `crypto.randomBytes(6).toString("base64url")` (not `nanoid`, which is ES-modules-only), used by `/songs/add`, its new-artist branch and `/artists/add` (`/update/songs/artists` was deleted 2026-12-22); then `npm uninstall shortid`.

    **Progress (2026-12-23):** step 1 is done for songs and artists. Client routes are `/song/:id` and `/artists/:artistID`, all links use `_id`, `GET /songs/:id` and `GET /artists/:id` exist, and `/utils/share-link` returns `song/<id>`. Old `Name/code` links are deliberately not redirected (no other users). Step 2 (a short-link collection) is not needed for now. Still to do: stop writing `shortenURL` in `/songs/add` and `/artists/add`, drop it from the artist search filter and the schemas, then `npm uninstall shortid` (step 5 becomes moot).

    **Still open on the new detail endpoints:**
    - **No liked flags.** `GET /songs/:id` and `GET /artists/:id` have no `optionalAuth`, and the client's `getSongById` sends no `credentials: "include"`, so the hearts on the song and artist pages are always empty. Add `optionalAuth`, pass `req.optionalUser` to the service, and add `credentials`.
    - **`artistsService.getArtist` returns whole song documents** (`comments`, `ratings`, `likes`, `__v`, …), in collection order, without liked flags. Replace its `$lookup` with `ArtistSchema.findById(id).lean()` + `songsService.list({ user, limit: 500, filter: { _id: { $in: ids } } })`, which gives the projected fields, narrowed artists, title order and `markLiked`.
    - `validateQuery` lives in `validators/songs.validator.js` but is generic (page/limit/search) and now also used by artists; move it to a shared validator.

---

## 5. Optimization summary (quick reference)

Ordered by expected payoff per hour of work:

| Change                            | Item | Why it pays                                                         |
| --------------------------------- | ---- | ------------------------------------------------------------------- |
| Atomic `$inc` on counters         | #11  | Removes a read+write per play; fixes lost updates                   |
| Batch the artist N+1              | #21  | 100 queries → 1 on a typical song list                              |
| Add missing indexes               | #16  | Collection scans → index seeks on the share-link and playlist paths |
| Cache the discovery feeds         | #31  | Eliminates repeated identical work incl. #21's cost                 |
| `.lean()` everywhere              | #13  | Drops Mongoose hydration on every list response                     |
| Pagination / result caps          | #20  | Bounds worst-case payload and memory                                |
| `compression` middleware          | —    | Not installed; JSON song lists compress well. One line.             |
| `Cache-Control` on `/api/uploads` | #32  | Audio and cover art currently revalidate on every play              |
| Reads as `GET`                    | #28  | Unlocks browser/CDN caching at all                                  |

---

## 6. SOLID — at what stages can each principle apply?

These are not abstract; each maps to a specific stage of the refactor and a specific piece of current code.

### S — Single Responsibility → _stage: the layering split (#30)_

The clearest violation is `PUT /songs/update/playnlikes`: one endpoint that increments a song's play count, increments every artist's play count, increments the user's play count, adds/removes a favourite, and adjusts a like counter — mutating three collections for three different verbs, with the verb selected by which body fields happen to be present. Split into `recordPlay(songId, userId)` and `setLike(songId, userId, liked)` as separate service methods behind separate endpoints. Secondary violations: `POST /users/signup` also owns avatar file upload and cleanup; `SongsRoute.js` holds three of the nine service domains from §2.

### O — Open/Closed → _stage: extracting the enrichers (#22)_

`UserSchema.favourites` already supports `category: ["Artist", "Song"]`, but every one of the six liked-status blocks hardcodes `category === "Song"`. Shipping "liked artists" means editing six copy-pasted blocks and hoping none were missed. A single `enrichWithLikes(docs, userId, category)` makes that feature an argument, not an edit. Same pattern for the two `score`-computing aggregations (`SongsRoute.js:311`, `ArtistsRoute.js:95`) with their magic weights `0.4/0.6` and `0.5/0.5` inline — a named, configurable ranking function would make tuning a config change.

### L — Liskov Substitution → _stage: response normalization (#17, #27)_

In plain JS this applies to **interface contracts** rather than class hierarchies, and the violation is real: `POST /artists/` returns `artists` as an array — except when exactly one matches, where it returns a bare object. Any client written against the contract breaks on the special case; the frontend carries branching code purely to absorb it. Same class of problem: `POST /artists/add` returning `201` with `success: false`, and `DELETE /artists/delete/songs` returning a bare array via `res.send()` while every sibling returns an envelope. A caller should never have to inspect the response to learn its shape.

### I — Interface Segregation → _stage: the auth middleware rework (#4, #28)_

`decodeToken` is a single fat interface: it _demands_ a token and 401s without one. But half the app needs only _optional_ identity — "tell me if this song is liked, if you happen to know who's asking." Because the fat interface can't express that, four handlers bypass middleware entirely and re-implement JWT decoding inline against `req.body.userToken`, which is exactly the code path that crashes the server (#3) and forces reads to be `POST`s (#28). Segregate into `requireAuth` (401s) and `attachUser` (never fails, sets `req.user` or leaves it undefined), and add `requireRole("admin")` for #1. This single change dissolves four separate problems on this list — probably the highest-leverage SOLID application here.

### D — Dependency Inversion → _stage: repositories (#30) and the storage adapter (#32)_

Three concrete dependencies are nailed directly into business logic:

- **Persistence:** handlers `require` Mongoose models and call `.find()`/`.save()` inline. Nothing can be tested without a live Mongo. → repository interfaces returning plain objects.
- **Storage:** the local-disk assumption is hardcoded in `multer.js`, `UserFileUpload.js`, and `Utils/DeleteFile.js`. → a `StorageAdapter` with `save`/`delete`/`getUrl`, implemented as `DiskStorage` today and `S3Storage` later, which is what makes #32 a swap rather than a rewrite.
- **Configuration:** `process.env` read at module scope in five files. → inject the config object (#23).

**Suggested sequence** (each stage enables the next): `attachUser`/`requireAuth` split (I) → config injection (D) → enricher extraction (O) → response normalization (L) → layering + repositories (D, S) → storage adapter (D).

---

## 7. Gaps that need filling

Things that don't exist at all, roughly by how much their absence costs:

**Correctness & safety**

- No tests, no CI (#34). No way to verify any item on this list didn't break something.
- No input validation library (#26). No output serialization layer either — Mongoose docs are `JSON.stringify`ed straight to the wire, which is why `POST /songs/likedSongs` and friends leak whatever fields the schema happens to have.
- No transactions anywhere, despite multi-collection writes in `playnlikes` and `songs/add` that can half-succeed and leave orphaned files or inconsistent counters.
- ~~No graceful shutdown.~~ Fixed in `c573f44`: `SIGTERM`/`SIGINT` close Socket.IO, the HTTP server and Mongo.
- ~~No DB connection failure handling.~~ Fixed in `c573f44`: `listen` waits for `mongoose.connect`, and a failed connection exits the process with code 1.

**Operability**

- No structured logging, no request IDs, no error tracking (#25). Debugging a production report means guessing.
- ~~No health/readiness endpoint (#29, deferred).~~ `GET /api/health` added 2026-12-21. No external monitor calls it yet.
- No `.env.example`, so onboarding requires reading `CLAUDE.md` to discover the four required variables.
- No `engines` field pinning a Node version; no Dockerfile / reproducible runtime.
- No metrics, no APM.

**API surface**

- No API documentation of any kind (no OpenAPI/Swagger, no route table in the README — and the README's documented folder structure describes a `controllers/` directory that has never existed).
- No versioning (`/api/v1`). Any breaking change breaks all deployed clients simultaneously.
- ~~No consistent 404 for unknown API routes.~~ Fixed in `c573f44`: unmatched `/api/*` requests return a JSON 404 before the SPA catch-all.
- No pagination contract (#20).

**Product/domain gaps the schemas imply but no code delivers**

- `UserSchema.role` exists, is never checked (#1).
- `SongSchema.comments[]` and `SongSchema.ratings[]` are fully modelled with sub-schemas, but the only code that touches either is the orphaned `POST /songs/add` passing them straight through from the request body (`SongsRoute.js:76-77`) — **nothing ever reads them, and no endpoint can add a comment or a rating to an existing song.** Dead schema, or unfinished features.
- No password reset, no email verification, no session revocation (which #4's forever-tokens make worse — there is no way to invalidate a leaked credential).
- Avatar upload is _mandatory_ at signup (`UsersRoute.js:75`), a hard blocker with no default-avatar fallback.
- No soft deletes or audit trail; `DELETE /songs/delete` unlinks a directory tree with no recovery path.

**Dependency hygiene**

- `mongodb` (`^6.8.0`) is a direct dependency alongside `mongoose`, which bundles its own driver — redundant, removable.
- `shortid` is deprecated upstream (already in `CLAUDE.md`). Replace with a `crypto`-based `makeSlug` helper rather than `nanoid` (whose current version is ES-modules-only); see the `28d072e` progress-log entry.
- `multer@1.x` is no longer maintained → `multer@2.x`.
- `uuid` is used for exactly one thing (chat message ids, `chatWebsocket.js:131`, `:138`) → `crypto.randomUUID()`, one fewer dependency.
- No `npm audit` in any workflow.

---

## 8. How to use this document

Same protocol as the frontend backlog. Pick one numbered item, or a small cluster where the dependency is called out — good natural pairings:

- **#3 + #9** — `asyncHandler` and the error middleware are one coherent change; #9 does little without #3.
- **#4 + #4b** — token expiry and `httpOnly` are one security fix, not two.
- **#11 + #12** — both live in `playnlikes` and both are atomicity fixes.
- **#6 + #8** — `trust proxy` is a prerequisite for working rate limits.
- **#1 + the ISP work in §6** — `requireRole` and the `requireAuth`/`attachUser` split are the same middleware rework.
- **#23 + #24** — the CORS lists are the first thing the new config module should own.

**Suggested starting point: #1 and #3.** They are the two items where the current behaviour is "a stranger with `curl` can destroy your data or take the server down," they're both small, and #3 pairs naturally with writing the first-ever test (#34) to prove the crash is gone.

Each item gets its own scoped plan and verification pass when picked — this document is deliberately not an implementation plan for everything at once. Mark items done here with a `~~strikethrough~~` and commit hash as they land.
