# The Stripper — MIDI clip stripping (spec, extends PLAN.md / PLAN-UI.md)

Adds a **MIDI** toggle. When on, jobs also strip arrangement **MIDI clips**: each clip is split at
gaps between notes, with every piece staying at its original position (same split-only rule as audio).
Read docs/TECHNICAL.md first; it describes the current code accurately.

## Behavior decisions
- "Silence" in a MIDI clip = time with no note sounding. A note sounds over
  `[start_time, start_time + duration]` (clip beats). **Muted notes count as sound**, so splitting never
  hides a note.
- Parameters that apply to MIDI: **Min Silence**, **Pre**, **Post**. They're in ms, converted to beats at
  the current song tempo: `beats = ms / 1000 * tempo / 60`.
  **Threshold does not apply. Min Sound does not apply**: dropping a short region would hide notes.
- An empty MIDI clip (no notes in range) → `isNoOp` → skipped, never deleted.
- Looped MIDI clips: skipped (same as audio).
- Toggle default **off**. Audio behavior is unchanged when off.
- Tempo automation does **not** cause MIDI skips (everything is in beats; only the ms→beats conversion of
  the three padding/gap params uses current tempo, which is acceptable).

## LOM facts (docs.cycling74.com/apiref/lom/clip)
- `Clip.get_all_notes_extended()` (Live 11.1+): all notes regardless of markers/loop. Returns a
  dictionary `{"notes":[{note_id, pitch, start_time, duration, velocity, mute, ...}]}`; `start_time` and
  `duration` in beats of **absolute clip time**. The JS return shape isn't documented: handle a JSON
  string, an array whose elements joined with "" form a JSON string, or an object (same as
  `parseWarpMarkers`).
- MIDI clips: `loop_start`/`loop_end`/`start_marker`/`end_marker` are all in clip beats. With
  `looping == 0`, loop_start/loop_end are the clip start/end.
- Tracks: MIDI tracks have `has_midi_input == 1`.

## core.js additions (pure; TDD in test/core.test.js)
- `parseNotes(raw)` → array of `{start, end, pitch, mute}` (end = start_time + duration). Accepts the three
  shapes above; throws on unrecognized input. Empty `{"notes":[]}` → `[]`.
- `msToBeats(ms, tempo)`.
- `midiRegions(notes, rangeStart, rangeEnd, p)` with `p = { minSilenceBeats, preBeats, postBeats }`:
  1. intervals = notes overlapping `(rangeStart, rangeEnd)`, clipped to the range (a note that starts
     before the range but sounds into it counts);
  2. sort, merge overlapping/touching;
  3. merge gaps `< minSilenceBeats`;
  4. pad (`-preBeats`, `+postBeats`), clamp to range, merge touching (reuse `mergeSegments` / epsilon).
  Returns regions in **absolute clip beats**. No notes → `[]`.
- `planMidiEdits(clip, regions)` → `[{loopStart: s, loopEnd: e, destBeat: clip.startTime + (s - clip.loopStart), lengthBeats: e - s}]`.
- Reuse `isNoOp` by passing range-relative regions: `isNoOp(regions shifted by -rangeStart, rangeEnd - rangeStart)`.
- `midiPreviewNotes(notes, rangeStart, rangeEnd)` → flat `[x0, x1, y, ...]`: x normalized 0..1 over the
  range (clipped), y = pitch normalized to 0..1 between min and max pitch of the visible notes
  (single pitch → 0.5). Notes fully outside the range are excluded.

## device.js changes
- `settings.midi = 0`; handler `midi(value)` stores it, sends `midienabled <0|1>` to the view.
- `isEligibleTrack`: audio tracks as before; **additionally** MIDI tracks (`has_midi_input == 1`) when
  `settings.midi == 1`. Group/frozen/solo rules unchanged.
- `readClip`: also read `is_midi_clip`-equivalent (`is_audio_clip == 0` → `clip.midi = true`). For MIDI
  read `looping, loop_start, loop_end, start_marker, end_marker, start_time, end_time, name` and notes via
  `api.call("get_all_notes_extended")` → `parseNotes`. Don't read file/sample props for MIDI.
- `skipReason`: MIDI clip while `settings.midi == 0` → "MIDI disabled" (only reachable for clips on audio
  tracks, which can't hold MIDI, so mostly defensive); looped → "looped clip". The audio-only rules don't
  apply to MIDI.
- Job flow: MIDI clips skip the analysis engine (no buffer reads). Compute `midiRegions` synchronously,
  apply the no-op check, then reuse the same finish/edit path as audio. Refactor so audio and MIDI share
  one function after regions are known, e.g.
  `finishClip(item, clip, plan, regionCount, silenceSec, timing)`.
  `silenceSec` for MIDI = silent beats × 60 / tempo.
- Editing: replace the `clip.warping` checks in `shapeScratch` / `restoreClip` with
  `usesBeatMarkers(clip) = clip.midi || clip.warping` (MIDI clips also need the marker pair set).
  Everything else in `stripClip` / `restoreClip` / `duplicateClip` works unchanged.
- Preview: MIDI clips are previewed (whatever the toggle state). Store
  `preview = { kind: "midi", notes, rangeStart, rangeEnd, clipId }`. Send
  `clip <durationSec> <name>`, then `midinotes ...midiPreviewNotes(...)`, then `sendRegions()`.
  `sendRegions()` branches on `preview.kind`: MIDI → `midiRegions` → normalized regions over the range,
  `silenceSec` as above. Audio path unchanged (rename audio kind `"audio"`).
  `durationSec` for MIDI = range beats × 60 / tempo (read tempo at preview time).
  An empty MIDI clip shows `empty "No notes in clip"`.
- Timing log for MIDI: `analysis 0ms` is fine (or `notes Xms`).

## view.js changes
- New messages: `midinotes x0 x1 y ...` (switches the preview to MIDI rendering, replaces the envelope) and
  `midienabled <0|1>`. `envelope` switches back to audio rendering. `clip` resets both.
- MIDI preview rendering: same header, silence spans and region logic as audio. Instead of envelope bars,
  draw each note as a 2px-high bar at `y` (top = high pitch), x from x0 to x1 (min 1px), in
  `live_display_line_one`; full alpha inside regions, `OUTSIDE_ALPHA` outside.
  **No threshold line, no threshold dragging** for MIDI previews.
- Header: when previewing MIDI and `midienabled == 0`, append " · MIDI off" to the summary, so the user
  knows Strip won't touch it.

## Patcher (tools/build.js)
- New `live.text` in **toggle** mode (`mode: 1`), text "MIDI" / texton "MIDI", parameter enum
  `["off","on"]`, parameter_type 2, initial 0, **not** invisible (it's a real, saved parameter),
  varname/longname "MIDI". Copy the toggle-mode field shape from a real local example (grep
  `"live.text"` with `"mode" : 1` or `"mode": 1` under Live 12 Suite\Resources\Max\resources).
  → `[prepend midi]` → codebox. Add it to the init trigger bang list (`uiIds`).
- Button row (y = 136, h 22, x from 396, total width 238): MIDI toggle 44 wide, gap 4, Analyze 92, gap 4,
  Strip Silence 94.

## Tests
- core: parseNotes (3 shapes, empty, bad input), msToBeats, midiRegions (overlap merge, gap merge,
  pre-range note sounding into range, clamp, padding merge, empty), planMidiEdits, midiPreviewNotes
  (normalization, single pitch, out-of-range exclusion).
- build: MIDI toggle exists with mode 1, initial 0, not invisible, wired to `prepend midi` → codebox,
  banged by the init trigger, presentation rects within 640×169 and not overlapping; view still paints
  every mode, including a MIDI preview (stubbed mgraphics).
- Docs: README (Controls table: MIDI toggle; what MIDI stripping means; Threshold/Min Sound don't apply to
  MIDI; muted notes count as sound; sustain-pedal note below) and docs/TECHNICAL.md (sections 4, 5, 6, 8,
  11, 12).

## Known limitation to document
- CC automation in clip envelopes (e.g. a sustain pedal held across a gap) is not considered: the gap
  is cut even if the pedal is down. Users can raise **Post** or **Min Silence**.
