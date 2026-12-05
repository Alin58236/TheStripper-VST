# Technical Documentation — TheStripper (Strip Silence for Max for Live)

Audience: developers maintaining or extending the device. For usage, see the [README](../README.md).
Original design specs: [PLAN.md](PLAN.md) (engine) and [PLAN-UI.md](PLAN-UI.md) (display).

---

## 1. Overview

TheStripper is a Max for Live **audio effect** (`.amxd`) for Ableton Live 12 (bundled Max 9).
It splits arrangement audio clips at silent gaps: every sound region becomes its own clip at its
original timeline position, and the silence becomes empty arrangement space.

**Goals**
- Non-destructive: audio files are never written; only clip boundaries change.
- Time-exact: no region moves, so multitrack sync is preserved.
- Never lose material: whole clips are never deleted; a failed edit restores the original.
- Tune visually before committing (preview + dry run).

**Non-goals (v1)**
- Closing gaps (ripple delete).
- Looped clips, non-WAV/AIFF media, take lanes, Session View editing.

### Why Max for Live and not VST/AU/AAX

A plugin only receives the audio stream during playback. It has no access to the host's
arrangement or clips, and Live doesn't support ARA. Max for Live exposes the **Live Object Model
(LOM)**, which can read and edit arrangement clips. The device passes audio through untouched
(`plugin~ → plugout~`), so where it sits in the signal chain doesn't matter.

---

## 2. Architecture

```mermaid
flowchart LR
  subgraph Patch["StripSilence.amxd (patcher)"]
    UI["live.dial ×5<br/>live.menu<br/>live.text ×2"]
    TD["live.thisdevice"]
    TC["themecolor ×9"]
    CB["v8.codebox<br/>core.js + device.js<br/>(engine)"]
    BUF["buffer~<br/>(analysis buffer)"]
    VIEW["v8ui<br/>core.js + view.js<br/>(display)"]
  end
  LIVE[("Live Object Model")]
  FILES[("Audio files<br/>WAV / AIFF")]

  UI -- "prepend <param>" --> CB
  TD -- "init sequence" --> CB
  CB -- "outlet 1: set / sizeinsamps / read" --> BUF
  BUF -- "right outlet bang → 'loaded'" --> CB
  BUF -. reads .-> FILES
  CB -- "outlet 0: view protocol" --> VIEW
  TC -- "color name r g b a" --> VIEW
  VIEW -- "threshold dB → route → dial" --> UI
  CB <-- "LiveAPI get/set/call/observe" --> LIVE
```

### Source modules

| File | Runs in | Responsibility | Max APIs |
|---|---|---|---|
| `src/core.js` | both scripts + Node tests | Pure logic: levels, region detection, warp math, edit planning, chunking, formatting | none (enforced by test) |
| `src/device.js` | `v8.codebox` | Engine: settings, job pipeline, analysis engine, preview, arrangement editing | `LiveAPI`, `Buffer`, `Task`, `outlet`, `post` |
| `src/view.js` | `v8ui` | Display: paints preview/progress/results, threshold dragging | `mgraphics`, `outlet` |
| `tools/build.js` | Node | Bundles sources, generates patcher JSON, writes `.amxd` | none |

`core.js` ends with a guarded `module.exports`, so the same file works as a Node module (tests)
and as plain concatenated script (Max). The build concatenates `core.js + device.js` into the
codebox and `core.js + view.js` into the v8ui, so **both scripts get their own copy of core**.

### Design principles
- **Pure core, thin glue.** Anything testable without Live lives in `core.js`.
- **Engine/view split.** The view never touches the LOM; it only renders messages.
- **Code embedded in the device.** `v8.codebox` (`code` field) and `v8ui` (`textfile.embed: 1`)
  carry their source inside the `.amxd`, so there are no external `.js` dependencies and nothing
  to freeze.

---

## 3. Patch wiring and initialization

The LOM is only available after the device is fully initialized, so nothing touches it from
global script code. `live.thisdevice` fires once Live is ready and drives a single trigger
(`t b b …`, 16 outlets). Max triggers fire **right to left**:

```mermaid
sequenceDiagram
  participant TD as live.thisdevice
  participant T as trigger (16 outlets)
  participant TC as themecolor ×9
  participant UI as dials + menu
  participant CB as codebox
  participant V as v8ui
  TD->>T: bang
  T->>TC: bang (rightmost outlets)
  TC->>V: color <name> r g b a
  T->>UI: bang
  UI->>CB: threshold / minsilence / minsound / prepad / postpad / scope
  CB->>V: threshold (+ regions if a preview exists)
  T->>CB: init (leftmost outlet, last)
  CB->>CB: rename buffer~, create Buffer, observe detail_clip
  CB->>V: status Ready
```

`init()` gives the `buffer~` a unique name (`stripsil_<time>_<rand>`) with `set <name>`, then binds
a JS `Buffer` to it. Max for Live's `---` name substitution doesn't apply inside JS strings,
so the name is created at runtime instead.

Message handler naming: padding handlers are `prepad`/`postpad` because a handler named `post`
would shadow Max's global `post()` logger.

---

## 4. Engine (`device.js`)

### 4.1 Job pipeline (Analyze / Strip Silence)

```mermaid
stateDiagram-v2
  [*] --> Idle
  Idle --> Collecting: analyze / strip
  Collecting --> NextClip: queue built
  NextClip --> Finished: queue empty
  NextClip --> Skip: unreadable / skipReason
  NextClip --> Analyzing: requestAnalysis
  Analyzing --> Skip: read timeout / all-zero / no-op
  Analyzing --> Editing: regions found (strip)
  Analyzing --> Record: regions found (analyze = dry run)
  Editing --> Record: success
  Editing --> Skip: edit failed (original restored)
  Record --> NextClip
  Skip --> NextClip
  Finished --> Idle: results + summary
```

1. **Collect.** Iterate `live_set tracks`. Keep tracks with `has_audio_input == 1`,
   `is_foldable == 0` (not a group), `is_frozen == 0`, and, when Scope is "Soloed", `solo == 1`.
   Queue every id in each track's `arrangement_clips`.
2. **Per clip:** `readClip()` reads every property needed up front (§6), then `skipReason()`:
   not audio, looped, non-WAV/AIFF extension, unwarped while tempo is automated
   (`master_track mixer_device song_tempo` → `automation_state != 0`), or warped with fewer than 2 warp markers.
3. **Analyze** via the shared analysis engine (§4.2).
4. **Decide.** `isAllZero` → skip ("could not read audio"). `detectRegions` → `isNoOp` (no
   regions, or one region spanning the whole clip) → skip ("nothing to strip").
5. **Edit** (strip only) with `stripClip()` (§5), then record stats and timing.

Every step is scheduled with `defer()` (a `Task` at 0 ms), so each clip is processed in its own
scheduler slice and the UI keeps redrawing between clips. `runGuarded()` wraps each task, and any
uncaught error aborts the job cleanly with an `Error: …` status.

### 4.2 Analysis engine

A single `buffer~` is shared by jobs and the preview, so the engine allows **exactly one file read
in flight**.

| Call | Behavior |
|---|---|
| `requestAnalysis(req)` | Start now if idle. Otherwise it becomes `pending`, latest wins; a replaced pending request gets `onError("superseded")` |
| `cancelAnalysis()` | Marks the current request cancelled. Its in-flight read still completes, then it's dropped and `pending` starts |
| read timeout (15 s) | `onError("read timeout")`, then `pending` starts |

A cancelled read is never aborted mid-flight, because `buffer~`'s completion bang carries no
identity. If a new read started while the old one was pending, a late bang could be taken as the
new read finishing. Letting the old read finish removes that race.

**Chunked reads.** `chunkPlan()` splits the clip's file range into ~20 s chunks, each a whole
multiple of the 10 ms analysis window, so windows never straddle chunks. For each chunk:

```
buf.send("sizeinsamps", maxChunkFrames, 2)      // once per clip
buf.send("read", path, startMs, durMs)          // per chunk; buffer~ bangs when done
buf.peek(ch, 0, frames)                         // ch = 1..min(2, channelcount)
```

`buffer~ read` with a duration doesn't resize the buffer, which is why it's pre-sized. Memory
stays bounded at about 20 s × 2 channels regardless of file length. Files with more than 2
channels are summed into 2 by `buffer~`.

Paths from Live are normalized to forward slashes for Max.

### 4.3 Preview

- `init()` creates `new LiveAPI(onDetailClip, "live_set view")` with `property = "detail_clip"`.
- The observer callback **never touches Live directly**. It defers `showPreview(id)`, because LOM
  changes made from inside a notification fail.
- id 0 (nothing selected, or the device was clicked) is ignored, so the last preview stays.
  Changes during a job are ignored.
- Preview uses the same engine and skip rules except "looped" and the tempo-automation rule.
  Session clips can be previewed.
- After loading, it keeps the full-resolution `levels` in memory. Every settings change re-runs
  `detectRegions()` on them (cheap: about 30 k windows for 5 minutes) and sends `regions` to the
  view. No re-read is needed.
- The envelope sent to the view is `downsampleMax(levels, 380)` clamped to ≥ -120 dB, because
  Max messages can't reliably carry `-Infinity`.

---

## 5. Editing algorithm

The LOM has no "split clip" function. What it offers is `Track.duplicate_clip_to_arrangement`,
`Track.delete_clip`, and settable clip boundaries. The device uses a **scratch-clip** method:

```mermaid
sequenceDiagram
  participant D as device.js
  participant T as Track
  participant O as Original clip
  participant S as Scratch clip
  participant R as Region clips
  D->>T: duplicate_clip_to_arrangement(original, scratchPos)
  T-->>S: created past the end of the track
  D->>T: delete_clip(original)
  loop each region, left to right
    D->>S: set loop_end=max, loop_start=s, loop_end=e (+ markers if warped)
    D->>S: verify end_time - start_time ≈ expected length
    D->>T: duplicate_clip_to_arrangement(scratch, destBeat)
    T-->>R: region clip at its original position
  end
  D->>T: delete_clip(scratch)
```

**Why this order:**
- In Live, placing a clip over another clip overwrites it. The scratch copy is shaped to the
  region's exact length *before* each duplicate, so a region clip never overlaps the next clip
  on the track.
- The original is deleted before regions are placed, so the regions don't overwrite it.
- The scratch position is `ceil(max end_time on track) + 16 beats`, which is always empty.

**Setting boundaries without hitting constraints.** `setSpan` sets the end to a safe maximum,
then the start, then the real end. That avoids Live rejecting a start later than the current end,
or an end earlier than the current start. The maximum is unit-specific: `loopEnd` for the loop
pair, `endMarker` for the marker pair.

**Verification.** After shaping, the scratch's arrangement length must match the planned length
within 0.01 beat. Otherwise an error is thrown with the actual property values in the message.

**Restore on failure.** Any error after the original is deleted triggers `restoreClip()`:
1. delete the region clips already created for this clip
2. reset the scratch to the original boundaries
3. duplicate it back to the original `start_time`
4. delete the scratch

If the restore itself fails, the scratch clip (a full copy of the original) is left past the end
of the track and its bar number is reported. The track's cached context is then dropped, so the
next clip computes a fresh scratch position and can't overwrite the backup.

**Finding new clips cheaply.** Per track, the job caches `{ api, ids: Set, scratchPos }`
(`trackContext`). After each duplicate the device reads `arrangement_clips` once and diffs it
against the cache (`addedIds`). Among the new ids it picks the one whose `start_time` equals the
target. The earlier version scanned every clip on the track after each duplicate, which was
O(n²) per track and made large strips slow.

**Cost per region:** about 6–8 property sets/gets, 1 duplicate, 1 list read, 1 `start_time` read.
The rest of the time goes to Live itself: it redraws and records an undo step after every change.

**Undo.** The documented LOM has no undo grouping (`begin_undo_step` is not documented), so a
strip produces many undo steps. Users are told to save first.

---

## 6. Time model

LOM units differ by warp state:

| Property | Warped clip | Unwarped clip |
|---|---|---|
| `loop_start`, `loop_end` (= clip start/end when not looping) | beats (clip time) | **seconds** in file |
| `start_marker`, `end_marker` | beats | beats (not used for unwarped) |
| `start_time`, `end_time` | arrangement beats | arrangement beats |
| `warp_markers[].sample_time` | seconds in file | n/a |
| `warp_markers[].beat_time` | clip beats | n/a |

**Analysis range (file seconds)**, `clipAnalysisRange`:
- unwarped: `[loop_start, loop_end]`
- warped: `[beatToSec(loop_start), beatToSec(loop_end)]`
- both clamped to `[0, sample_length / sample_rate]`

**Warp mapping**, `beatToSec` / `secToBeat`: piecewise-linear interpolation between sorted warp
markers, extrapolating with the first/last segment's slope.

**Edit plan**, `planClipEdits`, for each region `[s, e]` in file seconds:

| | loop_start / loop_end | destination (beats) | expected length (beats) |
|---|---|---|---|
| unwarped | `s`, `e` | `start_time + (s − loop_start) · tempo/60` | `(e − s) · tempo/60` |
| warped | `secToBeat(s)`, `secToBeat(e)` | `start_time + (secToBeat(s) − loop_start)` | `secToBeat(e) − secToBeat(s)` |

Unwarped clips under tempo automation are skipped because the constant-tempo formula would be wrong.

---

## 7. Region detection (`core.js`)

**Levels.** `windowLevelsDb` computes RMS per 10 ms window, per channel, and takes the max across
channels: `20·log10(rms)`, where digital silence is `-Infinity`. The threshold applies to the raw
file, before clip gain.

**`detectRegions(levels, windowSec, durationSec, p)`**
1. A window is *sound* if `level > thresholdDb`.
2. Join consecutive sound windows into segments.
3. Merge segments whose gap is `< minSilenceSec`.
4. Drop segments shorter than `minSoundSec`.
5. Pad each by `preSec` / `postSec`, clamped to `[0, durationSec]`.
6. Merge segments that now overlap or touch (1e-9 s tolerance for float error).

**Safety rules:** `isNoOp` treats *no regions* as a no-op. An all-silent result more likely means
a bad threshold or a failed read, so the clip is skipped, never deleted. `isAllZero` catches
reads that returned only digital silence.

---

## 8. View protocol (`codebox outlet 0 → v8ui`)

| Message | Args | Effect |
|---|---|---|
| `status` | text… | Footer text. Text starting with `Error` is drawn in `live_alert` |
| `empty` | text… | Mode **empty** with a centered hint |
| `loading` | frac, name… | Mode **loading**: progress bar + "Loading <name>" |
| `clip` | durationSec, name… | Mode **preview**, resets envelope and regions |
| `envelope` | dB × 380 | Envelope bars (≥ -120 dB) |
| `regions` | count, silenceSec, s0 e0 s1 e1… | Kept regions normalized to 0..1, plus header stats |
| `threshold` | dB | Threshold line position |
| `progress` | frac, text… | Mode **running**: progress bar + text |
| `results` | clips, regions, silenceSec, skipped, elapsedSec, dryRun | Mode **results** (`formatResultLines`) |
| `color` | name, r, g, b, a | Theme color from `themecolor` |

**View → patch:** `threshold <dB>` when the user drags in the plot area (0.5 dB steps). It goes
through `route threshold` into the Threshold `live.dial`. The dial is the single source of truth:
it outputs to the engine, which echoes `threshold` back to the view. The view doesn't re-emit on
incoming `threshold`, so there's no feedback loop, and the value stays a real Live parameter that
is saved, automatable and mappable.

**Rendering.** `mgraphics` with `relative_coords = 0`. Display scale is -90..0 dB (`dbToUnit` /
`unitToDb`, matching the dial range). Text is measured after the font is set (`drawText` →
`useFont` → `fitText`) so truncation with "…" uses correct widths.

---

## 9. Build and `.amxd` format

`npm run build` runs `tools/build.js`:
1. Reads Live's stock template `Resources/Misc/Max Devices/Max Audio Effect.amxd` (override with
   `STRIPSILENCE_TEMPLATE`) and reuses its top-level patcher fields.
2. Generates all boxes and patchlines programmatically. Ids are remapped to Max's `obj-N` convention.
3. Embeds code: `v8.codebox.code` and `v8ui.textfile = { text, filename: "none", embed: 1 }`.
4. Writes the container, a layout verified against Live's own `.amxd` files:

```
offset  bytes  content
0       4      "ampf"
4       4      u32le 4
8       4      "aaaa"        device type: aaaa audio fx, mmmm midi fx, iiii instrument
12      4      "meta"
16      4      u32le 4
20      4      u32le 0
24      4      "ptch"
28      4      u32le N       N = JSON bytes + 1
32      N      patcher JSON (UTF-8) + 0x00
```

`project.amxdtype = 1633771873` (`"aaaa"` as an integer). Presentation size is 640 × 169, opened
in presentation mode.

**Dependency:** the build needs Live installed (template path). `dist/` is gitignored; distribute
the `.amxd` via GitHub Releases.

---

## 10. Testing

```
npm test     # node --test (built-in runner, zero dependencies)
```

| Suite | Covers |
|---|---|
| `test/core.test.js` | Every `core.js` function: levels, detection rules, warp interpolation/extrapolation, id/warp parsing, range clamping, edit plans (warped/unwarped), chunking, formatting |
| `test/build.test.js` | `.amxd` header/length/NUL, JSON validity, `obj-N` ids, every patchline in range, codebox/v8ui wiring, themecolor chains and trigger order, presentation rects inside 640×169 with no overlaps, dial defaults, both embedded scripts parse, `core.js` free of Max globals, view.js paints every mode against a stubbed `mgraphics` |

**What tests can't cover:** real LOM behavior and real Max rendering. Changes to `device.js`
editing or LOM calls must be checked in Live on a throwaway set. Watch the Max Console: every
clip logs regions, silence, and `analysis Xms, edit Yms`.

---

## 11. LOM surface used

| Object | Members |
|---|---|
| `live_set` | `tempo`, `tracks` |
| `live_set view` | `detail_clip` (observed) |
| `live_set master_track mixer_device song_tempo` | `automation_state` |
| Track | `has_audio_input`, `is_foldable`, `is_frozen`, `solo`, `arrangement_clips`, `duplicate_clip_to_arrangement(clip, beat)`, `delete_clip(clip)` |
| Clip | `name`, `is_audio_clip`, `file_path`, `warping`, `looping`, `loop_start`, `loop_end`, `start_marker`, `end_marker`, `start_time`, `end_time`, `sample_rate`, `sample_length`, `warp_markers` |

Object ids are passed to `call()` as two atoms (`"id", n`). Ids are runtime-only; never persist them.

---

## 12. Known limitations and risks

| Item | Impact | Possible fix |
|---|---|---|
| No undo grouping | A strip produces many undo steps | Test the undocumented `Song.begin_undo_step` / `end_undo_step` |
| Looped clips skipped | User must unloop or consolidate | Plan regions per loop iteration |
| WAV/AIFF only | MP3/FLAC skipped | Parse via Node for Max, or ask users to consolidate |
| Tempo automation + unwarped | Skipped | Integrate the tempo automation envelope |
| Take lanes ignored | Comp lanes not processed | Iterate `take_lanes` |
| Edit speed bound by Live redraw | Large sets take time | Batch per track; nothing else to gain from threading (LOM is main-thread only) |
| Analysis in JS main thread | Long files briefly occupy the UI thread | Move analysis to `node.script` + worker threads |
| `buffer~` completion bang has no id | Mitigated by single-read engine | n/a |
| Build depends on a local Live install | CI can't build without the template | Vendor a minimal template |

---

## 13. Extending: adding a parameter

1. `tools/build.js`: add a spec to `DIAL_SPECS` (name, message, range, initial, unitstyle) and
   adjust the presentation grid if needed.
2. `src/device.js`: add the field to `settings`, a handler named after the message (avoid
   `post`, `outlet` and other Max globals), and call `sendRegions()` if it affects detection.
3. `src/core.js`: extend `detectRegions`' params, **test first** in `test/core.test.js`.
4. Update the defaults test in `test/build.test.js` and the README Controls table.
5. `npm test && npm run build`, then verify in Live.
