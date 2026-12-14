# GAINZ

A simple, no-BS weightlifting tracker PWA for your phone.

Track your workouts, see progress with candlestick charts, and keep all your data safely on your device — no account required, works offline.

## What it does

- Start a workout quickly, enter weight and reps with large touch-friendly controls
- Rest timer with vibration alert between sets
- See what you lifted last time for each exercise
- Reuse previous workouts as templates
- Hold a template in Load Template to rename it, add/remove/reorder exercises, and edit sets with optional weights and reps. Save Changes updates the template; Cancel leaves it unchanged. Create a template directly with New Template.
- Five starter templates match the Tuesday–Sunday training split and selected hearted exercises, with quad/hamstring emphasis and shoulders first on Saturday's machine day. They are added once without replacing existing data; weights and reps start at zero for you to fill in.
- Hold an exercise in the workout picker or Profile's Exercise Library to edit its name, muscle group, equipment, per-hand label, and favorite status; existing workout logs stay linked
- Add a short note at the top of the Workout screen about how the session went; it saves automatically when you finish, can be edited afterwards when holding a workout in History, and displays in History (list & calendar) and chart/expanded graph detail views
- Browse your history in list or calendar view
- Hold a workout day in History's list view (whether collapsed or expanded) to edit its date, time, note, exercises, order, and sets, or delete the workout
- Training days roll over at 06:00 Sweden time (Europe/Stockholm), so late-night workouts count toward the previous day across history, summaries, and progress charts
- View progress with TradingView-style candlestick charts
- Hold any graph (strength weight/reps, volume, total volume, bodyweight, or monthly workouts) to open a locked-landscape expanded view with pinch-to-zoom, timeline panning, detailed bottom dates, and a collapsible left-side details panel
- Track your bodyweight over time
- Hold a logged bodyweight to copy it into the entry field, then press LOG to save a new entry. Show all entries lets you reuse an older weight too.
- Plan your week in Profile → Routine - Splits: fixed Monday–Sunday rows prefilled with your weekly split, plus editable notes, saved automatically offline and included in backups
- Drag a routine cell’s bottom-right corner to resize it, including compact rest days; cell sizes save automatically too
- Track weekly hypertrophy set goals per muscle group via the top-right **Goals** button on Home, counting direct sets (1×) plus dynamic compound overlap (0.5×) against research-backed MEV/MAV/MRV targets, with clickable and swipeable week history
- Export and restore all your data as a JSON backup
- Dark and light themes

## How to install on Android

1. Open **Chrome** on your Android phone
2. Go to `https://zankae.github.io/gainz/`
3. Tap the Chrome menu (⋮) → **Add to Home screen**
4. Tap **Install**
5. Open GAINZ from your home screen — it works like a normal app, even offline!

## How to enable GitHub Pages (first-time setup)

1. Go to your repo on GitHub → **Settings** → **Pages**
2. Under **Build and deployment**, set **Source** to **GitHub Actions**
3. Push to `main` — the workflow builds and deploys automatically

## Development

```bash
npm ci              # Install dependencies
npm run dev         # Start dev server
npm run test -- --run  # Run tests
npm run build       # Production build
npm run preview     # Preview production build
```

## Tech

- React + TypeScript + Vite
- IndexedDB via Dexie (all data stored locally)
- SVG candlestick charts
- PWA with offline support via vite-plugin-pwa
- Fonts bundled locally — no CDN requests
