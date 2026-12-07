# Technical Documentation — The Stripper (Max for Live)

Audience: developers maintaining or extending the device. For usage, see the [README](../README.md).
Original design specs: [PLAN.md](PLAN.md) (engine), [PLAN-UI.md](PLAN-UI.md) (display) and [PLAN-MIDI.md](PLAN-MIDI.md) (MIDI clips).

---

## 1. Overview

The Stripper is a Max for Live **audio effect** (`.amxd`) for Ableton Live 12 (bundled Max 9).
It splits arrangement audio clips at silent gaps: every sound region becomes its own clip at its
original timeline position, and the silence becomes empty arrangement space. With the MIDI toggle
on, arrangement MIDI clips are split the same way at gaps between notes (see [PLAN-MIDI.md](PLAN-MIDI.md)).

**Goals**
- Non-destructive: audio files are never written; only clip boundaries change.
- Time-exact: no region moves, so multitrack sync is preserved.
- Never lose material by accident: only clips verified as entirely silent are deleted (never on a failed
  read); a failed edit restores the original.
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
  subgraph Patch["The Stripper.amxd (patcher)"]
    UI["live.dial ×5<br/>live.menu<br/>live.text ×3"]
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
| `src/core.js` | both scripts + Node tests | Pure logic: levels, region detection, warp math, note parsing and MIDI regions, edit planning, chunking, formatting | none (enforced by test) |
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
  CB->>CB: rename buffer~, create Buffer, observe detail_clip, read MIDI toggle
  CB->>V: status Ready
```

`init()` gives the `buffer~` a unique name (`stripsil_<time>_<rand>`) with `set <name>`, then binds
a JS `Buffer` to it. Max for Live's `---` name substitution doesn't apply inside JS strings,
so the name is created at runtime instead.

The MIDI toggle is deliberately **not** banged: a bang flips a `live.text` toggle. `init()` reads its
saved value with `this.patcher.getnamed("MIDI").getvalueof()` instead (falling back to off).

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

1. **Collect.** Iterate `live_set tracks`. `readTrackInfo` reads name, `has_audio_input`,
   `has_midi_input`, `is_foldable`, `is_frozen` and `solo`; the pure `trackIgnoreReason` returns
   "group track", "frozen", "not an audio or MIDI track", "MIDI track, MIDI toggle off" or
   "not soloed" (Scope "Soloed"), else null. Each ignored track is logged
   (`track "<name>": ignored (<reason>)`) and counted in `stats.ignored`, which the summary and
   results report as "N tracks ignored". Kept tracks with no `arrangement_clips` are logged as
   having no Arrangement clips (a hint that the clips live in Session View). Queue every id in each
   kept track's `arrangement_clips`.
2. **Per clip:** `readClip()` reads every property needed up front (§6), then `skipReason()`:
   not audio, looped, non-WAV/AIFF extension, or warped with fewer than 2 warp markers.
   Tempo automation (`master_track mixer_device song_tempo` → `automation_state != 0`, read once per job)
   no longer skips anything; it routes unwarped clips to the probe chain (§6).
   MIDI clips only have two rules: "MIDI disabled" (toggle off, defensive) and looped.
3. **Analyze** via the shared analysis engine (§4.2). MIDI clips skip the engine (no buffer reads):
   `processMidiClip` computes `midiRegions` synchronously from the notes read with
   `get_all_notes_extended`, then continues at step 4.
4. **Decide.** All-zero levels (`isAllZero`) count as real silence only if `isReadableFile` (Max's
   `File` object: the file opens and isn't empty) confirms the file; otherwise skip ("could not read
   audio"). Then `clipDecision(detectRegions(…))`: one region spanning the whole clip → skip
   ("nothing to strip"); **no regions → `removeSilentClip()`** deletes the clip (Analyze only counts
   it, in `stats.removed`, and its whole length as silence); otherwise split. MIDI keeps `isNoOp`, so
   an empty MIDI clip is skipped, never deleted.
5. **Edit** (strip only) with `stripClip()` (§5), then record stats and timing. Audio and MIDI
   share `finishClip()` from this point; the plan is passed as a function so a planning error
   still becomes an "edit failed" skip. For MIDI the timing log reads `analysis Xms` (the note
   computation, normally ~0 ms).

**MIDI regions** (`midiRegions`, §7): "silence" is time with no note sounding, muted notes count
as sound, and Min Silence / Pre / Post are converted from ms to beats with `msToBeats` at the
job's tempo. Threshold and Min Sound don't apply, since dropping a short region would hide notes.
An empty clip yields no regions, so `isNoOp` skips it and it is never deleted.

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
- Live also calls the callback with `["id", n]`, the id of the observed `View` object itself, when
  the observer is created. `detailClipId` only accepts `["detail_clip", "id", n]` notifications, so
  the View is never read as a clip (that used to log `'View' object has no attribute …` errors).
- id 0 (nothing selected, or the device was clicked) is ignored, so the last preview stays.
  Changes during a job are ignored.
- Preview uses the same engine and skip rules except "looped".
  Session clips can be previewed.
- MIDI clips are always previewed, whatever the toggle state, without the analysis engine:
  `showMidiPreview` reads the notes and tempo, stores `preview = { kind: "midi", notes, rangeStart,
  rangeEnd, tempo, clipId }` and sends `clip`, `midinotes`, then `regions`. A clip with no notes in
  range shows `empty "No notes in clip"`. `sendRegions()` branches on `preview.kind`
  (`"audio"` or `"midi"`), so settings changes recompute MIDI regions from the stored notes with
  no LOM access.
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
pair, `endMarker` for the marker pair. The marker pair is set for warped audio clips and for all
MIDI clips (`usesBeatMarkers`), which is the only editing difference between the two.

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

**MIDI clips.** Everything is in clip beats, so no conversion is needed. The analysis range is
`[loop_start, loop_end]` (the clip start/end when not looping), notes from
`get_all_notes_extended` are `start_time` / `duration` in absolute clip beats, and `planMidiEdits`
maps each region `[s, e]` to loop `s..e`, destination `start_time + (s − loop_start)` and length
`e − s`. Tempo only matters for converting the Min Silence / Pre / Post milliseconds to beats and
for the header durations, so tempo automation never causes a MIDI skip.

**Edit plan**, `planClipEdits`, for each region `[s, e]` in file seconds:

| | loop_start / loop_end | destination (beats) | expected length (beats) |
|---|---|---|---|
| unwarped | `s`, `e` | `start_time + (s − loop_start) · tempo/60` | `(e − s) · tempo/60` |
| warped | `secToBeat(s)`, `secToBeat(e)` | `start_time + (secToBeat(s) − loop_start)` | `secToBeat(e) − secToBeat(s)` |

**Probe chain**, `stripClipChained`, for unwarped clips while `tempoAutomated` (the constant-tempo
formula would be wrong, and the LOM can't read the tempo envelope). An unwarped clip keeps its
real-time length, so Live converts seconds to beats when a clip is duplicated to a new position.
`planChainSteps(loop_start, regions, MIN_PROBE_SEC)` gives each region `{ loopStart, loopEnd, gap }`,
where `gap` is the file-seconds span since the previous region (`null` if none). Left to right, with
`cursor` starting at `start_time` (the original is already deleted, so the span is free):

1. Gap ≥ `MIN_PROBE_SEC` (0.05 s): shape the scratch to the gap, duplicate it to `cursor`, read the
   probe's `end_time` as the new `cursor`, delete the probe.
2. Shorter gap: `cursor += gap · beatsPerSec`, using the rate measured from the last placed region
   (`job.tempo / 60` before the first). Live may refuse very short clips; the error is negligible.
3. Shape the scratch to the region (no length check; the scratch sits at a different tempo), duplicate
   it to `cursor`, then `cursor = end_time`.

Probes are tracked in `created` while they exist, so a failure restores the original as usual. If the
last region ends at `loop_end` and the final `end_time` differs from the clip's by more than
`LENGTH_TOLERANCE_BEATS`, a drift warning is posted (no abort).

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

**`midiRegions(notes, rangeStart, rangeEnd, p)`** (beats, `p = { minSilenceBeats, preBeats, postBeats }`)
1. Keep notes overlapping the range, clipped to it (a note that starts before the range but sounds
   into it counts).
2. Sort and merge overlapping or touching notes.
3. Merge gaps shorter than `minSilenceBeats`.
4. Pad by `preBeats` / `postBeats`, clamp to the range and merge touching regions.

Regions are in absolute clip beats. `isNoOp` is applied to the regions shifted by `-rangeStart`
(`shiftRegions`). `parseNotes` accepts a JSON string, an array of string pieces or an object, like
`parseWarpMarkers`. `midiPreviewNotes` flattens visible notes to `x0 x1 y` triples for the view
(x over the range, y by pitch between the lowest and highest visible note, 0.5 for a single pitch).

**Safety rules:** `clipDecision` returns `remove` for no regions, `keep` for one region spanning the
clip, otherwise `split`. A whole audio clip is deleted only when it's genuinely silent: digital
silence (`isAllZero`) must come from a file that `isReadableFile` confirms, because a failed read
also looks like all zeros. A threshold set far too high still makes every clip count as silent,
which is why the preview flags "Silent clip · will be deleted" and Analyze reports
`N silent clips would be deleted`. `isNoOp` (no regions = no-op) is kept for MIDI.

---

## 8. View protocol (`codebox outlet 0 → v8ui`)

| Message | Args | Effect |
|---|---|---|
| `status` | text… | Footer text. Text starting with `Error` is drawn in `live_alert` |
| `empty` | text… | Mode **empty** with a centered hint |
| `loading` | frac, name… | Mode **loading**: progress bar + "Loading <name>" |
| `clip` | durationSec, name… | Mode **preview**, resets envelope, notes and regions |
| `envelope` | dB × 380 | Envelope bars (≥ -120 dB). Switches to audio rendering |
| `midinotes` | x0 x1 y … | Switches the preview to MIDI rendering and replaces the envelope. Each note is a 2px bar, `y` = 1 for the highest pitch |
| `midienabled` | 0 or 1 | Mirrors the MIDI toggle. A MIDI preview with it off appends `· MIDI off` to the header |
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

MIDI previews use the same header, silence spans and region logic as audio. They draw no
threshold line and don't start threshold drags. The `midi` handler in the engine forwards the
toggle as `midienabled`; the view keeps it across `clip` messages.

**Rendering.** `mgraphics` with `relative_coords = 0`. Display scale is -90..0 dB (`dbToUnit` /
`unitToDb`, matching the dial range). Text is measured after the font is set (`drawText` →
`useFont` → `fitText`) so truncation with "…" uses correct widths.

---

## 9. Build and `.amxd` format

`npm run build` runs `tools/build.js`:
1. Starts from `BASE_PATCHER`, a constant holding the top-level patcher fields of Live's stock
   Max Audio Effect template (fileversion, default fonts, grid and toolbar flags, `project`). The
   build reads nothing outside the repo and needs no Live install.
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
in presentation mode. The MIDI toggle is a `live.text` in toggle mode (the real toggle shape
omits the `mode` key; only buttons write `"mode": 0`) with a visible, saved `off`/`on` parameter.
The button row at y = 136 is MIDI (44 wide), Analyze (92), Strip Silence (94), 4px apart.

`dist/` is gitignored; the `.amxd` and the installers are distributed via GitHub Releases (§14).

---

## 10. Testing

```
npm test     # node --test (built-in runner, zero dependencies)
```

| Suite | Covers |
|---|---|
| `test/core.test.js` | Every `core.js` function: levels, detection rules, warp interpolation/extrapolation, id/warp parsing, range clamping, edit plans (warped/unwarped), chunking, formatting, note parsing, `midiRegions`, MIDI edit plans and preview notes |
| `test/installer.test.js` | `installer/macos/detect-user-library.sh` run through `sh` against `installer/test/fixtures/` (relocated library with spaces, newest-mtime choice, XML entities, no Library.cfg, default prefs root). Skipped if `sh` is missing |
| `test/build.test.js` | `.amxd` header/length/NUL, JSON validity, `obj-N` ids, every patchline in range, codebox/v8ui wiring, themecolor chains and trigger order, presentation rects inside 640×169 with no overlaps, dial defaults, MIDI toggle shape/wiring (never banged), button row layout, both embedded scripts parse, `core.js` free of Max globals, view.js paints every mode (including MIDI previews) against a stubbed `mgraphics`, build is self-contained (no Live paths, works with an empty environment) |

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
| Track | `has_audio_input`, `has_midi_input`, `is_foldable`, `is_frozen`, `solo`, `arrangement_clips`, `duplicate_clip_to_arrangement(clip, beat)`, `delete_clip(clip)` |
| Clip | `name`, `is_audio_clip`, `file_path`, `warping`, `looping`, `loop_start`, `loop_end`, `start_marker`, `end_marker`, `start_time`, `end_time`, `sample_rate`, `sample_length`, `warp_markers`, `get_all_notes_extended()` (MIDI) |

Object ids are passed to `call()` as two atoms (`"id", n`). Ids are runtime-only; never persist them.

---

## 12. Known limitations and risks

| Item | Impact | Possible fix |
|---|---|---|
| No undo grouping | A strip produces many undo steps | Test the undocumented `Song.begin_undo_step` / `end_undo_step` |
| Looped clips skipped | User must unloop or consolidate | Plan regions per loop iteration |
| WAV/AIFF only | MP3/FLAC skipped | Parse via Node for Max, or ask users to consolidate |
| Tempo automation + unwarped | Probe chain adds one duplicate and delete per gap, so it is slower; gaps under 50 ms are extrapolated at the local rate | Read the tempo automation envelope if the LOM ever exposes it |
| Take lanes ignored | Comp lanes not processed | Iterate `take_lanes` |
| MIDI: CC / pedal automation ignored | A sustain pedal held across a gap is still cut | Raise Post or Min Silence; or read clip envelopes |
| MIDI: looped clips skipped, tempo read once per job | Looped MIDI clips are untouched | Plan regions per loop iteration |
| Edit speed bound by Live redraw | Large sets take time | Batch per track; nothing else to gain from threading (LOM is main-thread only) |
| Analysis in JS main thread | Long files briefly occupy the UI thread | Move analysis to `node.script` + worker threads |
| `buffer~` completion bang has no id | Mitigated by single-read engine | n/a |
| Installers are unsigned | One-time SmartScreen / Gatekeeper warning | Add code signing and notarization secrets plus a signing step per job |
| Windows installer can't read non-ASCII User Library paths | Falls back to Documents; user must Browse | Parse Library.cfg as UTF-8 |

---

## 13. Extending: adding a parameter

1. `tools/build.js`: add a spec to `DIAL_SPECS` (name, message, range, initial, unitstyle) and
   adjust the presentation grid if needed.
2. `src/device.js`: add the field to `settings`, a handler named after the message (avoid
   `post`, `outlet` and other Max globals), and call `sendRegions()` if it affects detection.
3. `src/core.js`: extend `detectRegions`' params, **test first** in `test/core.test.js`.
4. Update the defaults test in `test/build.test.js` and the README Controls table.
5. `npm test && npm run build`, then verify in Live.

---

## 14. Installers & releases

Both installers copy `The Stripper.amxd` to `<User Library>/Presets/Audio Effects/Max Audio Effect`,
which shows up in Live's browser under Audio Effects > Max Audio Effect. They are unsigned.

**Finding the User Library.** Live stores it in `Library.cfg`:

```xml
<ProjectName Value="User Library" />
<ProjectPath Value="C:/Users/me/Documents/Ableton" />
```

The library is `ProjectPath/ProjectName`. Several Live versions can leave several files, so the
most recently modified one wins (version folder names don't sort correctly as text). Without a
usable file, the fallback is `Documents\Ableton\User Library` (Windows) or
`~/Music/Ableton/User Library` (macOS).

| | Windows | macOS |
|---|---|---|
| Config location | `%APPDATA%\Ableton\Live <ver>\Preferences\Library.cfg` | `~/Library/Preferences/Ableton/Live <ver>/Library.cfg` |
| Sources | `installer/windows/TheStripper.iss` | `installer/macos/` |
| Packaging | Inno Setup 6, per-user (`PrivilegesRequired=lowest`), `TheStripper-<ver>-Windows-Setup.exe` | `osacompile` installer app inside a DMG, `TheStripper-<ver>-macOS.dmg` |
| Folder choice | Directory page with Browse (`DefaultDirName={code:DetectDeviceDir}`) | Dialog with Install / Choose Folder... / Cancel |
| Uninstall | `unins000.exe` in the install folder (Apps & features) | Delete the `.amxd` |

**Windows.** `[Code]` enumerates `{userappdata}\Ableton\Live *`, compares the `Library.cfg`
last-write FILETIMEs (read with `GetFileTime` from kernel32) and extracts the two values with
string parsing, decoding XML entities. The file is UTF-8 but read as ANSI, so non-ASCII paths are
a known limitation: a path that doesn't exist after decoding falls back to Documents. `UsePreviousAppDir=yes`
reuses the last folder on upgrade. The version comes from `ISCC /DAppVersion=<version>`.
The `AppId` GUID must never change, or upgrades and uninstall break.

**macOS.** A `.pkg` can't offer an arbitrary destination, so the DMG holds an AppleScript app
(`Install The Stripper.applescript`) plus the `.amxd`, `README.txt` and the license. The app finds the
`.amxd` and `detect-user-library.sh` in its own `Contents/Resources` (copied in after `osacompile`, then
re-signed ad hoc). `detect-user-library.sh [prefs-root]` is POSIX sh using only BSD/GNU-compatible
`ls`, `sed`, `tr` and `head`; the optional argument lets tests point it at fixtures.

**Release workflow** (`.github/workflows/release.yml`), triggered by pushing a tag `v*`:

1. `build` (ubuntu): tag must equal `v` + `package.json` version (a suffix such as `-rc1` is allowed,
   the part before the first `-` must match), `npm test`, `npm run build`, upload the `.amxd` and the release notes (`.github/release-notes.md` with
   `{{VERSION}}` filled in).
2. `windows`: compile the installer on GitHub's runner (Inno Setup is normally preinstalled there; if
   not, the job installs it with the runner's built-in Chocolatey), then smoke test:
   silent install to a temp folder, check the file, silent uninstall, check it is gone; repeat with the
   default folder (the runner has no Live, so this exercises the Documents fallback).
3. `macos`: run `test/installer.test.js`, build the app and DMG, mount it and check its contents.
4. `release`: `gh release create <tag> --draft --generate-notes --notes <filled template>` (the template,
   with download buttons and a "Which file do I need?" table, is prepended to GitHub's changelog) with
   `TheStripper-<ver>-Windows-Setup.exe`, `TheStripper-<ver>-macOS.dmg` and
   `TheStripper-<ver>-Device-Only.zip` (the `.amxd`, zipped because GitHub turns spaces in asset names into
   dots). `--prerelease` for tags containing `-`. It is a draft: review and publish it by hand.

The download buttons are SVGs in `docs/assets/`. The release notes load them from `main` on
`raw.githubusercontent.com`, so they must exist on `main` before tagging. `test/release.test.js` keeps the
asset names in the Inno script, the workflow and the template in sync.

End users need none of these tools: the `.exe` and `.dmg` are self-contained. To compile the Windows
installer locally instead of in CI, install Inno Setup 6 once (`winget install JRSoftware.InnoSetup`),
run `npm run build`, then `ISCC /DAppVersion=1.0.0 installer\windows\TheStripper.iss`.

To cut a release: bump `package.json`, merge, then `git tag v1.0.0 && git push origin v1.0.0`.
To try the pipeline first, push `v1.0.0-rc1`, then delete the draft and the tag.
