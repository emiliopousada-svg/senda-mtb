# App scripts

The HTML shell and styles live in `index.html` and `styles.css`. Runtime code is split by feature so changes to one area are easier to locate.

## Load order

`index.html` loads the Leaflet and MapLibre libraries followed by `core.bundle.js`, which `scripts/prepare-web.js` builds from ordered classic scripts. These scripts share application state and expose functions to inline handlers, so keep the order in that bundle intentional. `community.bundle.js` and `tools.bundle.js` are loaded on demand when their pages are opened.

The core bundle loads configuration and the statistics engine first, then `community-route-geometry.js` before the map, route, and community-route consumers. `gps-background.js` is loaded between `gps.js` and `recording.js` and exposes a callback-based service for the native background watcher. The geometry module exposes its helpers through `CommunityRouteGeometry`. The core bundle includes group ranking filters and duel controls; the community bundle contains social, segment, league, and hub UI modules.

The statistics engine reads saved GPS points without modifying them. Its focused regression tests run with `npm run test:statistics`.
The route-analysis view uses the engine's filtered GPS segments for Leaflet and keeps its map layers separate from the main map. Its elevation profile can be compared across two recorded activities and moves a marker to the selected GPS point; it uses the selected map style online and the existing IGN tile cache offline.
Evolution views group activities by their local start date, with weekly or monthly history and period comparisons. VAM includes only climbing elevation with valid timed GPS intervals. Personal records use available activity data only; time records exclude estimated moving times, longest sustained climb uses the engine's filtered GPS/elevation analysis, and segment records remain unavailable until the app has defined segments.
The sensor view reports only recorded heart rate, cadence, and power samples. Heart-rate zones use the maximum estimated as `220 - age`; weight, height, and age are stored in the signed-in PocketBase profile and stay hidden until the user chooses **Modify profile**. Height is available for future power estimation; current power values and Coggan zones still require power-meter samples. FTP is configured manually; the app does not estimate it automatically. An optional avatar is resized to at most 512 pixels and JPEG-compressed to 256 KB before upload. The PocketBase `users` auth collection needs a single-file `avatar` field that accepts JPEG files up to 256 KB; see `CONFIGURAR-PERFIL-USUARIO.md`. Coggan power-zone time uses a user-configured FTP and valid adjacent GPS sensor readings; the FTP is stored locally, and power-zone times remain unavailable until it is configured.
The profile's habitual locality is stored in the private `users.homeLocation` field, restored after sign-in, and never published automatically. A locality already saved on-device is linked to the account on the first sign-in if that account has no locality yet.

Group membership is optional for recording rides, saving private routes, and viewing personal statistics. Joining a group does not enable live-location sharing: it is off by default and must be explicitly enabled for the active group. The opt-in is stored on the current device and scoped to the account and group; switching or leaving a group disables it. Stopping location sharing does not remove group membership.
Group league marks are recalculated on the server from the rider's own synchronized route track; only aggregate metrics and an internal route reference are saved to the group ranking. Suspicious metrics are held out of all standings until a group admin approves them. Optional self-declared bike/skill categories filter the group ranking; the default remains general. Segment duels begin when the challenged member accepts and collect server-matched attempts from synchronized rides during the seven-day window. These checks do not prove that a rider's GPS device or uploaded track is authentic. The season date is the activity start time read from the server-side synchronized track; the track remains private and is not published to group members.

Route photos are JPEG-reencoded and capped at 600 KB each. They are stored as photo POIs in the local route and private track sync; they are uploaded to the public community route only after the user explicitly confirms publication. Private sync includes route descriptions and activity types. The routes page separates completed activities, public community routes, and saved GPX/KML/GeoJSON/FIT tracks; route folders are not currently supported. Community ratings, comments, and favorites require merging the optional collections in `community_performance.json`.

FIT import uses the MIT-licensed `fit-file-parser` package, bundled into the offline web shell by `prepare-web.js`. Imported tracks keep valid GPS, time, altitude and heart-rate records and can be previewed, exported as GPX, followed, or converted to a recorded ride.

## Screen and GPS power use

Outside an active recording, Android follows the device's normal screen timeout. During a foreground recording, the Android activity prevents the display from turning off; after five minutes without touch or keyboard input, it lowers the actual window brightness and shows a touch-to-wake layer. When the app goes to the background, the system may turn off the display while native location tracking continues. Browsers use the Screen Wake Lock API and a dark overlay where native brightness control is unavailable.

The web GPS watch uses low-power mode while the app is idle, switches to fresh high-accuracy fixes while recording or following a route, and stops when the app is hidden outside a recording. `gps-background.js` owns the native background-watcher lifecycle and retries; `recording.js` coordinates the service through a small callback-based interface. During native background recording, the background watcher replaces the web watch and uses the same four-metre movement threshold as track sampling. Poor-accuracy fixes and impossible jumps remain excluded from recorded tracks.

When following a route online, the app requests Valhalla map-matched turn instructions from the PocketBase server and announces mapped street/trail names about 50 metres ahead. If offline or the service is unavailable, it keeps the geometric turn guidance; off-route and return-to-route announcements continue to work in either mode.

The Cockpit's optional OLED saver keeps only speed, elapsed time, distance and activity/GPS status on a true-black screen. While the Cockpit is active it dims after 20 seconds, then briefly restores brightness around 40 metres before a detected turn or on a route deviation. This dims rather than powers off the display; mobile operating systems do not reliably allow a web view to wake a fully sleeping screen.

Garage maintenance alerts use local ride history to track chain distance, tubeless-fluid age, suspension moving time and brake-pad descent. Route analysis refreshes when a ride is saved or the route history changes, never during GPS tracking.

`scripts/prepare-web.js` copies this directory into the Capacitor web bundle. The service worker precaches these files for PWA startup without a network connection.

## APK versions and updates

`package.json` is the single source of truth for the app version. Before publishing an APK update, increment its patch, minor, or major version. The web bundle and Android APK use that version. GitHub Actions also adds the workflow run number to Android's `versionCode`, so every CI build has a higher code while local builds continue to use the semantic-version code.

GitHub Actions signs release APKs using the dedicated keystore configured by the `MTB_SIGNING_*` secrets and checks its SHA-256 against the `MTB_SIGNING_CERT_SHA256` Actions variable. The new signing certificate differs from previously published APKs, so uninstall those versions before installing the new release; this removes local app data. Export or synchronize routes first if you need to keep them. Keep the new keystore unchanged for all later updates. Local debug builds use a separate debug keystore and cannot update a release APK.
