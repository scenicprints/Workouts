# Workouts

A fresh, clean workout app that runs in the browser and keeps every byte of your data on your device.

**Live app:** https://scenicprints.github.io/Workouts/

Open it on your phone and choose "Add to Home Screen" to install it. It works offline after the first load.

## What it does

- **Progress dashboard first.** Streak, sessions and volume this week, an 8-week volume chart, recent PRs and your bodyweight trend, with today's session one tap away at the top.
- **Fast set logging.** One exercise at a time with an exercise bar across the top. Each set shows last time's numbers, pre-filled weight and reps, and one tap logs it and starts the rest timer. Upcoming sets follow what you just lifted. Warm-up sets, a plate calculator, exercise swaps within the same muscle group, and a running session clock.
- **Programs ship with the app.** Every `.json` file in `docs/programs` is picked up at build time and listed under More → Import a program; drop a file in that folder and it appears, with no list to edit. The file marked `"mine": true` is *my* plan: the app loads it by itself, so a program designed for me arrives with an app update instead of waiting to be imported by hand. It never overwrites a plan in use — it loads silently only when there is no active plan, or when it is replacing its own earlier copy that has no workouts logged against it. Otherwise the home screen offers it in one tap and leaves the active plan alone. Edit the file and the next update reloads it; delete the plan on the phone and the app takes the hint and stops. A file that fails validation is named on the import page with the reason instead of quietly vanishing. See `src/lib/programs.ts` and `src/lib/autoProgram.ts`.
- **Program generator.** Pick a goal (strength, size, general fitness, conditioning), days per week, session length, weeks and deloads, and skip any equipment you lack. You get a split built from the big lifts with sets, reps, rest and increments filled in. Or build routines and plans by hand.
- **Progression on reps and weight only.** Hit every target rep and the next session's weight goes up one step; miss and it repeats; miss twice at the same weight and it drops to the step nearest 90%. Optional rep ranges (double progression): reps climb to the top of the range, then the weight goes up. Deload weeks drop to 90%, optionally one set fewer. A start weight of 0 gets a suggestion from your history. No effort ratings.
- **The step comes from the equipment, not a setting.** A routine's increment is only a seed. Once two different weights have been logged for an exercise, the app works out what that machine or rack actually moves in (10 lb stacks, 15 lb stacks, 5 lb dumbbells, a stack that runs 15-25-35) and every target lands on that grid; one mistyped number does not fool it. When one step is more than 10% of the load, reps climb two above the routine's target before the weight moves, four above when it is more than 20%, so a light pulldown is not asked to jump 12% at once. The doubled jump after an easy session only happens while two steps stay within 10%. The Workout page's weight pad nudges by the learned step, and each exercise page shows it. When you know the machine better than the log does, set the equipment up once: Equipment in the exercise menu (mid-workout or on the exercise page) lists your gear ("Cable stack", "Dumbbells", "Leg press") with its step, lightest weight and heaviest weight; tap one to link the exercise to it, or set up a new one there. Every exercise on the same gear shares its numbers, and when the step is left blank it is learned from all of their weights pooled. Tick "No maximum" for no ceiling. A set step beats a learned one, nothing drops under the floor, and at the ceiling the weight stays while reps climb without end. See `src/lib/loadStep.ts`.
- **Readiness steers progression.** Before each session the app reads the last month of watch and scale data plus your recent results and scores recovery out of 100: resting heart rate against the three weeks before, sleep, the last session's heart rate against your usual, how many lifts missed in the last two sessions, and a week of steps at half your usual. Green (80+) progresses everything. Amber holds compound loads after a clean session while reps and accessories still climb. Red holds everything and drops a set; red two weeks running turns the session into a deload. Bodyweight falling more than 1% a week or lean mass down 1.5% on the month holds compounds too and says to eat. While bodyweight is trending down, a stall only resets when reps fall between two misses (or after four misses), because holding a weight in a deficit is a win. Beat every set by two reps and the next jump is doubled. Every exercise carries a one-line note saying why its target is what it is. Nothing is gated until there is enough data. See `src/lib/readiness.ts` for the exact numbers.
- **Health flags on the plan page.** Resting heart rate 5+ bpm over your 28-day average, sleep under 6.5 h, or weekly bodyweight change outside 0.25–1%. The app points; you decide.
- **The plan is a sequence, not a calendar.** Finishing a workout moves it one day. Skip or jump to any day yourself; the app never guesses what to do with a missed day.
- **Body tracking.** Bodyweight with a 7-day average and 30-day change, measurements with deltas, and a quick how-do-you-feel rating.
- **Compare with a friend through GitHub.** Optional. Each person's summary and backup goes into one file in a private repo, written with a fine-grained token that lives only on the device. The Friends page compares streaks, weekly volume and best lifts. No server, no accounts.
- **Health Connect and Pixel Watch (Android app).** Imports weight, body fat and lean mass from your scale, heart rate and calories from the watch for each workout, and daily steps, sleep and resting heart rate. Daily calories and protein from nutrition records, and the weight and body fat logged in BodyComp, are imported too (BodyComp writes them to Health Connect). Writes finished strength sessions back to Health Connect so they show in Fitbit. The web app cannot do this; the Android build can.
- **Private by design.** Data lives in IndexedDB in your browser. No analytics. Export and import a JSON backup from Settings.
- **Cardio in the workout.** Any exercise with equipment "Cardio" (incline treadmill walk, treadmill run, bike, elliptical, rower, stair climber, outdoor walk) is logged as one block instead of sets: an optional timer, minutes, distance, speed and incline (treadmills and walks) or level (machines), average heart rate and calories. The Android app fills heart rate and calories from the watch for the timed stretch. Last time's machine settings carry over; cardio never counts toward volume, PRs or progression. In a routine a cardio row is just minutes. See `src/lib/cardio.ts`.
- **One keypad that gets out of the way.** Tap anywhere outside it to close it (the tap still does what it was for); changing pages closes it too. While it is up the page and any sheet leave room for it, so whatever it covers can be scrolled into view, and the field being edited is lifted above it.
- **Out of scope for good:** GPS, any social feed, likes or comments, nutrition logging (BodyComp does that and hands it over through Health Connect).

## Stack

- React 19 + TypeScript, built with Vite
- Dexie (IndexedDB) for storage, `dexie-react-hooks` for live queries
- `react-router-dom` with hash routing so it works on GitHub Pages
- `vite-plugin-pwa` for the manifest and offline service worker
- Vitest for tests, oxlint for linting

No UI framework. Plain CSS with custom properties, dark and light themes from the system setting.

## Develop

```powershell
npm install
npm run dev
```

```powershell
npm test
npm run lint
npm run build
```

The GitHub sync test is skipped unless a token is present. To run it against the private data repo:

```powershell
$env:WORKOUTS_SYNC_TOKEN = (gh auth token); npm test
```

`npm run icons` regenerates the PNG app icons from `scripts/make-icons.mjs` (no native dependencies).

## Android app

The same code ships as an Android app through Capacitor, with a small Kotlin plugin (`android/app/src/main/java/com/scenicprints/workouts/HealthConnectPlugin.kt`) that bridges Health Connect. CI builds a signed APK on every push to `main` and attaches it to a GitHub release:

**Download:** https://github.com/scenicprints/Workouts/releases/latest/download/workouts.apk

Install it from the phone's browser, allow installs from that source when asked, then connect Health Connect from Settings. Updates install over the previous version because every build is signed with the same key (kept in GitHub Actions secrets, never in the repo).

To build locally you need a JDK 17+ and the Android SDK:

```powershell
npm run build:native
```

```powershell
cd android; .\gradlew assembleDebug
```

## Deploy

Pushing to `main` runs lint, tests and the build, then publishes `dist/` to GitHub Pages via `.github/workflows/deploy.yml`. The app is built with `base: '/Workouts/'`; set `VITE_BASE=/` to build for a root domain.

## Layout

```
src/
  db.ts              Dexie schema, types, seed exercises, backup import/export
  lib/progression.ts Target weights, deloads, plan position, 1RM estimate
  lib/loadStep.ts    What each piece of equipment moves in, learned from logged weights; grid snapping
  lib/readiness.ts   Recovery score and body-trend gate from Health Connect data and recent results
  lib/sessions.ts    Start / finish / discard workouts, plan cursor, skip and jump
  lib/generator.ts   Program generator: splits, prescriptions, exercise rotation
  lib/programs.ts    The program files in docs/programs, read at build time
  lib/autoProgram.ts Keeps the plan marked "mine" loaded, without overwriting one in use
  lib/stats.ts       Weekly stats, best lifts, the summary that gets synced
  lib/sync.ts        GitHub contents API push and pull
  lib/plates.ts      Plate calculator
  lib/health.ts      Health Connect bridge and sync (Android app only)
  lib/format.ts      Dates, durations, weekly streak
  lib/alerts.ts      Beep and vibrate
  hooks/             Rest timer store, settings
  components/        Layout, rest timer bar, exercise picker, number field, charts, plate calculator, health settings
android/             Capacitor Android project with the Kotlin Health Connect plugin
  pages/             Home, Workout, History, Body, More, Generate, Friends, Library, Exercise, Routine, Plan, Settings
  test/              Vitest suites
```

## License

MIT
