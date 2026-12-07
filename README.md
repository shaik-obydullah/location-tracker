# Location Tracker

A React Native app that records your location over time and lets you review each tracking session as a route on a map. Everything is stored locally on the device in SQLite — no account, no backend, no data leaves the phone.

## Features

- **Hands-free auto-tracking** — recording starts automatically when the app opens; no START button required.
- **Live map** of the current trail using Leaflet + OpenStreetMap inside a `WebView`.
- **Auto-split trips** — a drive becomes its own session and is closed automatically after the vehicle has been stationary for ~3 minutes, so History shows one row per leg.
- **Session history** — every trip shows its start time, end time, and point count.
- **Session detail** — view a completed or in-progress track as a polyline with start and end markers.
- **Foreground service** via `react-native-background-actions` keeps GPS recording while the screen is off / app is in the background, with a persistent notification.
- **Location checks** — if location permission or GPS is disabled the app warns you and resumes recording automatically once it is available again.
- **Local-only storage** with `@op-engineering/op-sqlite`.
- **Clear data** for locations only, or all sessions and locations.

## Tech stack

| Layer | Choice |
| --- | --- |
| Framework | React Native 0.87 (New Architecture, Hermes) |
| Language | TypeScript |
| Storage | `@op-engineering/op-sqlite` |
| Location | `react-native-geolocation-service` |
| Background tasks | `react-native-background-actions` (foreground service) |
| Maps | `react-native-webview` + Leaflet 1.9 + OpenStreetMap tiles |

## Requirements

- Node.js **>= 22.11.0**
- npm (or yarn)
- Android Studio + Android SDK (compile SDK 36) for Android
- Xcode + CocoaPods for iOS
- A physical device or emulator with location services enabled

## Getting started

Install dependencies:

```sh
npm install
```

Start Metro:

```sh
npm start
```

Run the app in another terminal:

```sh
npm run android
# or
npm run ios
```

For iOS, install pods first (and again whenever native dependencies change):

```sh
bundle install
bundle exec pod install
npm run ios
```

## Permissions

On first launch the app requests location permission. The tracking service runs as an Android
**foreground service** with a persistent "Location Tracker — Recording your trips" notification;
this is what allows GPS to keep running with the screen off. On Android 13+ the app also needs
notification permission to show that notification.

The app does not require an API key: maps are rendered from OpenStreetMap tiles through Leaflet. The unused `GOOGLE_MAPS_API_KEY` placeholder in `android/gradle.properties` is left over from the template and can be ignored.

## How tracking works

- Tracking starts automatically when `LocationProvider` mounts; there is no manual START step.
- `locationService` starts a `react-native-background-actions` foreground service
  (`foregroundServiceType: location`) to keep the process and GPS alive in the background.
- It subscribes to `watchPosition` (`distanceFilter: 20 m`, `interval: 30 s`, high accuracy).
- Every position is passed to the trip manager, which writes it to the `locations` table
  with the active `session_id`.
- **Auto-split trips:** a session is created once the vehicle has moved ~50 m (or reports a
  moving speed). It is closed after ~3 minutes without movement, so each leg gets its own
  History row. Moving again starts a new session, and buffered points are included.
- Every 15 s (and when the app returns to the foreground) the service checks permission and
  probes GPS. If GPS is off or permission is missing it warns (in-app banner + alert,
  notification in the background) and automatically resumes once location is available.
- Pausing from the home screen ends the current trip and stops the notification; resuming
  re-enables auto-tracking.
- The home map refreshes every 5 seconds while tracking is active and shows the current trip.

## Project structure

```
App.tsx                      Screen switching (home / history / detail)
index.js                     App registration
src/
  components/MapComponent.tsx     Live trail map (Leaflet in a WebView)
  context/LocationContext.tsx     Auto-start tracking, status, cached locations
  database/locationDB.ts          SQLite schema and queries
  screens/HomeScreen.tsx          Status, pause/resume, clear, open history
  screens/HistoryScreen.tsx       List of tracking sessions
  screens/SessionDetailScreen.tsx Per-session track on a map
  services/locationService.ts     Permissions, GPS checks, watch, foreground service
  services/tripManager.ts         Movement detection + auto-split sessions
android/                     Native Android project
ios/                         Native iOS project
scripts/generate_icons.py    Generates launcher icons from the brand palette
```

## Database

SQLite file: `locationtracker.sqlite`

```sql
CREATE TABLE locations (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  latitude   REAL NOT NULL,
  longitude  REAL NOT NULL,
  accuracy   REAL,
  speed      REAL,
  session_id INTEGER,
  timestamp  DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE sessions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  start_time  DATETIME DEFAULT CURRENT_TIMESTAMP,
  end_time    DATETIME,
  point_count INTEGER DEFAULT 0
);
```

## Scripts

| Command | Description |
| --- | --- |
| `npm start` | Start Metro |
| `npm run android` | Build and run on Android |
| `npm run ios` | Build and run on iOS |
| `npm run lint` | ESLint |
| `npm test` | Jest |

## Release build (Android)

```sh
cd android
./gradlew assembleRelease
```

The output APK is written to `android/app/build/outputs/apk/release/`. Note that the
template signs release builds with the **debug keystore** — generate and configure a
real keystore before distributing.

The repository also includes a prebuilt `LocationTracker-release.apk` at the project root.

### Dockerized Android build

`docker-compose.yml` and `Dockerfile.android` provide a container with Node 22 and the
Android toolchain. The image builds `FROM rnecommerce-android_env:latest`, which must
exist locally or be replaced with your own base image.

```sh
docker compose run --rm android-builder
```

## Known limitations

- Trip splitting is heuristic: a trip closes after ~3 minutes without significant movement.
  Short stops stay in the same trip; long stops (e.g. a delivery/meal break) split it.
- GPS accuracy varies indoors; movement thresholds (~50 m to start, ~30 m to continue) use
  the reported coordinates and can be noisy in dense urban areas.
- The foreground service keeps recording with the screen off, but aggressive OEM battery
  managers (Samsung "Put unused apps to sleep", etc.) can still stop it — exclude the app
  from battery optimisation for best results.
- If Android kills the whole app process, recording stops until the app is reopened; the
  foreground service only registers its headless restart task while the process is alive.
- Maps require network access to fetch OpenStreetMap tiles.
- Release builds are debug-signed and ProGuard is disabled.
