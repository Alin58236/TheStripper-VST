# Strip Silence — custom UI (spec, extends PLAN.md)

Adds a `v8ui` display: waveform preview with threshold line and detected regions,
progress during jobs, results readout. Engine stays in the `v8.codebox` (device.js); the
display is a pure view (view.js). Read PLAN.md first.

## Verified Max facts (from files under Live 12 Suite\Resources\Max\resources)
- `v8ui` embeds code via a `textfile` box field (shape copied from jit.gl.pix.maxhelp):
  `"textfile": { "text": "<code>", "filename": "none", "flags": 0, "embed": 1, "autowatch": 0 }`
  plus `"filename": "none"` on the box. Example box: help/max/v8ui.maxhelp
  (numinlets 1, numoutlets 1, outlettype [""], parameter_enable 0).
- Drawing: `mgraphics.init(); mgraphics.relative_coords = 0; mgraphics.autofill = 0;`,
  `function paint()`, `mgraphics.redraw()`. Size: `mgraphics.size` ([w, h]) — fall back to
  `box.rect` (`[l,t,r,b]`) if undefined. Pointer events: `onpointerdown/onpointermove/
  onpointerup(e)` with `e.clientX`, `e.clientY`, `e.buttons` (see help/max/v8ui-pointer-test.js).
- Theme colors: `[themecolor <name>]` outputs RGBA (list) from its left outlet on bang and
  whenever the theme changes. Feed each through `[prepend color <name>]` into the v8ui.
  Colors used: `live_lcd_bg`, `live_lcd_frame`, `live_lcd_title`, `live_display_line_one`
  (envelope), `live_display_line_two` (silence/dim), `live_threshold_line_color`,
  `live_value_bar` (progress), `live_display_scale_text` (labels), `live_alert` (errors).
  Bang every themecolor from the live.thisdevice trigger at init. Keep sensible dark
  defaults in view.js in case a color never arrives.

## Layout (device height 169, width 640)
- v8ui display: presentation `[6, 6, 380, 157]`.
- Right panel (x ≥ 396): 3×2 grid of the 5 dials + scope `live.menu` in the 6th cell
  (cells ~76×58), buttons Analyze / Strip Silence in a row below (y ≈ 136, h 22).
- Remove the status `live.comment` — status moves into the display footer.

## core.js additions (pure, TDD in test/core.test.js)
- `downsampleMax(levels, n)` → length-n array, each = max of its bucket (empty input →
  n × -Infinity; n ≥ levels.length → bucketing still yields n values, repeating as needed).
- `normalizeRegions(regions, durationSec)` → flat `[s0, e0, s1, e1, ...]` in 0..1.
- `silenceSeconds(regions, durationSec)` → durationSec − sum(region lengths).
- `dbToUnit(db, minDb = -90, maxDb = 0)` → clamp to 0..1 (−Infinity → 0);
  `unitToDb(u, minDb = -90, maxDb = 0)` inverse (clamped).
- `formatDuration` export it (exists). `formatResultLines(stats, elapsedSec)` → array of
  short lines for the results view, e.g.
  `["Done", "12 clips · 57 regions", "3m 12s silence removed", "2 skipped · 8.4s"]`
  (dry run: "Analysis" header and "would be removed").

## view.js (v8ui; bundled as core.js + view.js; no LiveAPI, no Task)
`inlets = 1; outlets = 1;` Outlet 0 emits `threshold <dB>` when the user drags.

State: `mode` ∈ `empty | loading | preview | running | results`, plus `status` footer text.
Messages (from codebox outlet 0, and themecolor):
- `color <name> r g b a`
- `empty <text...>` → mode empty with centered hint (e.g. "Select an audio clip to preview").
- `loading <frac> <name...>` → mode loading, thin progress bar + "Loading <name>".
- `clip <durationSec> <name...>` then `envelope f f ...` (downsampled dB, length = display
  width in px) → mode preview.
- `regions <regionCount> <silenceSec> s0 e0 s1 e1 ...` (normalized) → redraw.
- `threshold <dB>` → redraw threshold line (also sent while dragging locally).
- `progress <frac> <text...>` → mode running: bar + text (e.g. "Stripping 4/31 · Vox").
- `results <clips> <regions> <silenceSec> <skipped> <elapsedSec> <dryRun 0|1>` → mode results.
- `status <text...>` → footer text (errors starting with "Error" drawn in live_alert).

Paint (`live_lcd_bg` fill, 1px `live_lcd_frame` border, rounded 3px):
- preview: header row (h 14): clip name left (truncate with "…"), right
  "N regions · 1m 04s silence (37%)". Plot area below header, above footer (h 12):
  - silence spans (outside regions): fill `live_display_line_two` at ~25% alpha.
  - envelope: vertical 1px bars from bottom to `dbToUnit(level)` height in
    `live_display_line_one`; bars inside regions full alpha, outside 40% alpha.
  - threshold: horizontal 1px line `live_threshold_line_color` + small label "-50 dB".
- loading / running: centered text + 4px progress bar (`live_value_bar`).
- results: `formatResultLines` centered, first line larger.
- empty: centered hint text in `live_display_scale_text`.
- footer: `status` text, small, left-aligned.
Interaction: in preview mode, pointer down/drag in the plot area sets threshold =
`unitToDb(1 - y/plotHeight)` rounded to 0.5 dB, outlet `threshold <dB>`, redraw.
Cursor near the threshold line is not required. Ignore pointer input in other modes.

## device.js changes
- `outlets = 2`: outlet 0 → v8ui (was the status comment), outlet 1 → buffer~ (unchanged). `setStatus(text)` sends `status <text>` to the view.
- Analysis engine refactor (shared by jobs and preview), one read in flight at a time:
  `requestAnalysis({ clip, onDone(levels), onError(reason), onProgress(frac) })`.
  - If idle: start. If a read is in flight: store as `pending` (latest wins; a replaced
    pending gets `onError("superseded")` — callers ignore that reason silently).
  - `cancelAnalysis()`: marks current cancelled; its in-flight read still completes
    (late `loaded` bangs must never be confused with a new read), then the engine drops
    it and starts `pending`, if any.
  - Read timeout 15 s as before → `onError("read timeout")`, then start pending.
- Jobs use the engine (behavior unchanged). `startJob` cancels any preview analysis and
  clears pending preview. Job progress: `progress <frac> <text>` per clip and per chunk
  (frac = (clipIndex + chunkFrac) / total). On finish: `results ...` (with elapsed s) and
  footer status = formatSummary. After a strip (not analyze) the previewed clip is gone:
  keep results view; next detail_clip change shows a preview again.
- Preview:
  - At `init`, observe `live_set view` property `detail_clip` with
    `new LiveAPI(callback, "live_set view")` + `api.property = "detail_clip"`.
    Callback args look like `["detail_clip", "id", 12]` — parse with parseIdList.
    Never touch Live from inside the callback: `defer(...)` (notification rule).
  - Ignore id 0 (keep last preview). Ignore changes while a job runs.
  - For a new audio clip id (not the one already previewed): readClip (+ `name`), apply
    the same skipReason rules except "looped" (preview looped/session clips too, but if
    the skip reason is unsupported file / too few markers show `empty <reason>`).
    Send `loading`, request analysis, on done keep `preview = { clipId, levels, windowSec,
    durationSec }`, send `clip`, `envelope downsampleMax(levels, 380)`, then
    `sendRegions()`.
  - `sendRegions()`: detectRegions with current settings → `regions count silence ...norm`.
    Call it from every setting handler (threshold/minsilence/minsound/prepad/postpad)
    when a preview exists; `threshold` also forwards `threshold <dB>` to the view.
- Keep all existing editing logic, timing logs and safety behavior.

## Patcher changes (tools/build.js)
- Device width 640. New `v8ui` box (embedded code = core.js + view.js), presentation rect
  above. codebox outlet 0 → v8ui inlet 0. v8ui outlet 0 → `[route threshold]` outlet 0 →
  Threshold `live.dial` inlet 0 (dial then outputs through its existing prepend path).
- 9 `[themecolor <name>]` boxes → `[prepend color <name>]` → v8ui. Extend the
  live.thisdevice trigger so each themecolor gets a bang before `init` (order: colors and
  dials first, `init` last).
- Remove the status live.comment and its line.
- Update test/build.test.js: v8ui code parses, codebox wiring (0→… removed status; now
  0→v8ui, 1→buffer~), themecolor wiring, ids still obj-N, presentation rects within
  640×169, no overlapping presentation rects among UI boxes.
