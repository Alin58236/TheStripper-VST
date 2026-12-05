# Strip Silence — Max for Live device (spec)

Target: Ableton Live 12.4 Suite (bundled Max 9, `v8` engine). Windows + macOS.
Goal: one-click "strip silence" for **arrangement audio clips**. **Split only** — the
sound regions stay exactly where they were in time; silent parts become empty space.
Nothing moves.

## Why M4L and not VST/AU
Plugins only see the audio stream. The Live Object Model (LOM) gives M4L access to
arrangement clips. The device sits anywhere (typically the Master) and passes audio
through untouched.

## Repo layout
```
src/core.js        pure logic, no Max APIs. CommonJS export guarded:
                   if (typeof module !== "undefined" && module.exports) module.exports = {...}
src/device.js      Max/Live glue (LiveAPI, Buffer, Task, outlet, post). No exports.
test/core.test.js  node:test + node:assert (built-in; NO third-party deps)
tools/build.js     bundles core.js + device.js -> code string, generates patcher JSON,
                   writes dist/StripSilence.amxd
package.json       "scripts": { "test": "node --test test/", "build": "node tools/build.js" }
```
TDD: write tests in `test/core.test.js` first, then implement `core.js`.

## core.js — pure functions (all times in SECONDS unless suffixed)

### `windowLevelsDb(channels, windowFrames)`
`channels`: array of Float32Array/Array (one per channel, equal length).
Returns array of dBFS RMS per window (window = `windowFrames` frames; last partial window
included). Level of a window = **max over channels** of that channel's RMS. Silence floor:
RMS 0 → `-Infinity` (use `20*log10(rms)`; log10(0) = -Infinity is fine).

### `detectRegions(levelsDb, windowSec, durationSec, p)`
`p = { thresholdDb, minSilenceSec, minSoundSec, preSec, postSec }`.
1. Window i is "sound" if `levelsDb[i] > thresholdDb`. Window i spans
   `[i*windowSec, min((i+1)*windowSec, durationSec)]`.
2. Build contiguous sound segments.
3. Merge consecutive segments whose gap `< minSilenceSec`.
4. Drop segments whose length `< minSoundSec`.
5. Pad: `start -= preSec`, `end += postSec`, clamp to `[0, durationSec]`.
6. Merge overlapping/touching segments after padding.
Returns `[{start, end}]` sorted, relative to the analyzed range (0 = range start).

### `isNoOp(regions, durationSec, epsSec = 0.001)`
True if `regions` is empty **or** is a single region covering `[0, durationSec]` within eps.
(Empty is treated as no-op on purpose: **never delete a whole clip** — an all-silent result
more likely means a failed read or a bad threshold.)

### Warp mapping (warp markers: `[{beat_time, sample_time}]`, sample_time in seconds of file)
- `beatToSec(markers, beat)` and `secToBeat(markers, sec)`: sort by beat_time; linear
  interpolation between bracketing markers; outside the range extrapolate using the first/
  last segment's slope. Throw `Error` if fewer than 2 markers.

### `parseWarpMarkers(raw)`
LiveAPI `get("warp_markers")` may return: a JSON string, an array whose elements joined
with "" form a JSON string, or an already-parsed object. JSON shape:
`{"warp_markers":[{"sample_time":x,"beat_time":y},...]}`. Return the array. Throw on failure.

### `parseIdList(raw)`
LiveAPI list properties return e.g. `["id", 12, "id", 13]` (or `"id 12 id 13"` string, or
`[]` / `["id", 0]`). Return numeric ids, excluding 0.

### `clipAnalysisRange(clip)` → `{startSec, endSec}` (seconds in the audio FILE)
`clip = { warping, looping, loopStart, loopEnd, warpMarkers, startTime, tempo }`
- unwarped: `[loopStart, loopEnd]` (LOM gives seconds for unwarped clips)
- warped: `[beatToSec(m, loopStart), beatToSec(m, loopEnd)]`

### `planClipEdits(clip, regionsFileSec)` → `[{loopStart, loopEnd, destBeat, lengthBeats}]`
`regionsFileSec`: absolute file seconds (caller adds range start to detectRegions output).
- unwarped: `loopStart=s, loopEnd=e, destBeat = startTime + (s - clip.loopStart) * tempo/60,
  lengthBeats = (e - s) * tempo/60`
- warped: `bs = secToBeat(m, s), be = secToBeat(m, e); loopStart=bs, loopEnd=be,
  destBeat = startTime + (bs - clip.loopStart), lengthBeats = be - bs`

### `chunkPlan(startSec, endSec, sampleRate, chunkSec, windowFrames)`
Splits the file range into chunks for `buffer~ read`. Each chunk frame count is a multiple
of `windowFrames` (except possibly the last) so windows never straddle chunks.
Returns `[{startMs, durMs, frames}]`. `frames` = exact frame count to analyze in that chunk.

### `isAllZero(levelsDb)` → true if every level is `-Infinity` (treat as read failure).

### `formatSummary(stats)` → short human string, e.g.
`"Done: 12 clips → 57 regions, 3m 12s silence removed. 2 skipped (see Max window)."`

## device.js — Max glue (bundled into a `v8.codebox` after core.js)

`inlets = 1; outlets = 2;` outlet 0 → status `live.comment` (send `"set", text`);
outlet 1 → `buffer~` (send `"set", uniqueName` once at init).

### Messages handled
- `init` — from `live.thisdevice` (after UI values are pushed). Create unique buffer name
  `"stripsil_" + Date.now() + "_" + random`, `outlet(1, "set", name)`, then
  `buf = new Buffer(name)`. Status "Ready".
- `threshold f` (dB), `minsilence f` (ms), `minsound f` (ms), `pre f` (ms), `post f` (ms),
  `scope i` (0 = All Audio Tracks, 1 = Soloed Tracks). Store; defaults -50 / 300 / 50 / 10 / 100 / 0.
- `analyze` — run pipeline without editing (dry run): report regions + silence removed.
- `strip` — run pipeline with editing.
- `loaded` — buffer~ finished a read (from buffer~ right outlet). **Do not process inline**:
  schedule via `new Task(fn).schedule(0)` (read may complete re-entrantly).
- Ignore `analyze`/`strip` while busy (status "Busy…").

### Pipeline (async state machine)
1. Collect tracks: `live_set tracks` ids. Keep track if `has_audio_input == 1`,
   `is_foldable == 0`, `is_frozen == 0`, and (scope 1) `solo == 1`.
2. Per track collect arrangement clips (`arrangement_clips`). Per clip read: `is_audio_clip`,
   `file_path`, `warping`, `looping`, `loop_start`, `loop_end`, `start_marker`, `end_marker`,
   `start_time`, `end_time`, `sample_rate`, `sample_length`, `warp_markers` (warped only).
   Read `live_set tempo` once.
3. Skip (log reason with `post`, count as skipped): non-audio; `looping == 1`; extension not
   `.wav/.wave/.aif/.aiff` (case-insens.); unwarped clip while tempo is automated
   (`live_set master_track mixer_device song_tempo` → `automation_state != 0`); warped clip
   with < 2 warp markers.
4. Normalize path: replace `\` with `/`.
5. Analysis: `chunkPlan(range, sample_rate, chunkSec = 20, windowFrames = round(0.010*sr))`.
   Per chunk: `buf.send("sizeinsamps", frames)` (once per clip using the max chunk frames),
   `buf.send("read", path, startMs, durMs)`; wait for `loaded` (timeout 15 s via Task →
   skip clip "read timeout"). Then `buf.peek(ch, 0, frames)` for ch = 1..min(2, channelcount())
   and append `windowLevelsDb`. Buffer~ is created as `buffer~ <name> 1000 2` in the patch.
6. If `isAllZero` → skip ("could not read audio"). `detectRegions` → offset by range start →
   if `isNoOp` → skip ("nothing to strip"). Accumulate stats (regions, silence seconds).
7. If dry run: next clip. Else edit (all synchronous LOM calls, wrapped in try/catch):
   a. `scratchPos = ceil(max end_time of all arrangement clips on this track) + 16` beats.
   b. `track.call("duplicate_clip_to_arrangement", "id", clipId, scratchPos)`; find scratch
      clip = arrangement clip with `|start_time - scratchPos| < 1e-3`. Missing → abort clip
      (original untouched).
   c. `track.call("delete_clip", "id", clipId)` (original).
   d. For each plan item in order:
      - set scratch `loop_end` = original loopEnd, then `loop_start` = item.loopStart,
        then `loop_end` = item.loopEnd. If warped also set `end_marker` = original loopEnd,
        `start_marker` = item.loopStart, `end_marker` = item.loopEnd (same order trick).
      - verify scratch `end_time - start_time` ≈ `item.lengthBeats` (tolerance 0.01 beat);
        on mismatch throw (message includes expected/actual + the property values).
      - `duplicate_clip_to_arrangement` scratch → `item.destBeat`; remember new clip id
        (find by start_time ≈ destBeat).
   e. Delete scratch.
   f. On any error after (c): **restore** — delete region clips already created for this
      clip, set scratch back to the original loop range (and markers), duplicate scratch to
      the original `start_time`, delete scratch. If restore itself fails, leave the scratch
      clip in place and report its bar position. Log full error via `post`.
8. Re-read the track's `arrangement_clips` is NOT needed between clips — ids of untouched
   clips stay valid; collect the clip list per track before editing that track.
9. Finish: status `formatSummary(stats)`; detailed per-clip log in Max window.

LiveAPI notes: create LiveAPI objects only after `init` (never in global code).
`new LiveAPI("id " + n)` or `new LiveAPI("live_set tracks 3")`. `get()` returns arrays —
use `[0]` for scalars. Pass object ids to `call` as two args: `"id", n`.

## Patcher (generated by tools/build.js)
Device type: audio effect. `.amxd` byte layout (verified against Live's own templates):
```
"ampf" | u32le 4 | "aaaa" | "meta" | u32le 4 | 00 00 00 00 | "ptch" | u32le N | <JSON utf8> 00
```
N = JSON byte length + 1 (trailing NUL). Base the JSON on Live's stock template
`C:\ProgramData\Ableton\Live 12 Suite\Resources\Misc\Max Devices\Max Audio Effect.amxd`
(same top-level keys; `project.amxdtype = 1633771873`; set `appversion` major 9;
`openinpresentation: 1`; `devicewidth` ≈ 420).

Objects:
- `plugin~` → `plugout~` (both channels) — audio passthrough.
- `live.thisdevice` → `[t b b b b b b b]` → (right-to-left) bang each UI object so it outputs
  its current value, then last (leftmost) a message box `init` → codebox.
- UI (presentation, `parameter_enable: 1`, `saved_attribute_attributes.valueof`):
  - `live.dial` Threshold: type 0 float, min -90, max 0, initial -50, unitstyle 4 (dB) → `[prepend threshold]`
  - `live.dial` Min Silence: 20..5000, init 300, unitstyle 2 (Time ms) → `[prepend minsilence]`
  - `live.dial` Min Sound: 0..2000, init 50, unitstyle 2 → `[prepend minsound]`
  - `live.dial` Pre: 0..500, init 10, unitstyle 2 → `[prepend pre]`
  - `live.dial` Post: 0..2000, init 100, unitstyle 2 → `[prepend post]`
  - `live.menu` Scope: type 2 enum `["All Audio Tracks","Soloed Tracks"]` → `[prepend scope]`
  - `live.text` "Analyze" (mode 0 = button) → `[route bang 1]` (outlets 0 and 1) → msg `analyze`
  - `live.text` "Strip Silence" (mode 0) → `[route bang 1]` → msg `strip`
  - `live.comment` status (wide), receives `set ...` from codebox outlet 0.
- `buffer~ <placeholder> 1000 2`; codebox outlet 1 → buffer~ inlet; buffer~ right outlet →
  message box `loaded` → codebox.
- `v8.codebox`: `"code"` = bundled source, `"filename": "none"`, numinlets 1, numoutlets 2.
  (JSON shape verified from Max's own `v8.codebox.maxhelp`.)

Every box needs: `id`, `maxclass`, `numinlets`, `numoutlets`, `outlettype` (where outlets
exist), `patching_rect`; UI boxes also `presentation: 1`, `presentation_rect`, `varname`.
`lines` use `{"patchline":{"source":["obj-a",outlet],"destination":["obj-b",inlet]}}`.

## Known limitations (v1, document in README)
- Looped arrangement clips, non-WAV/AIFF files, unwarped clips under tempo automation: skipped.
- >2-channel files: only first 2 channels analyzed.
- Undo may take several Ctrl+Z steps (LOM exposes no undo grouping). Save before stripping.
- Threshold measures the raw file, before clip gain.
