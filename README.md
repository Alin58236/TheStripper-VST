# TheStripper-VST
The Stripper is a Max For Live device that does exactly what the name says. It strips.. Silence in wav clips. Because Ableton doesn't bother to introduce that feature after 13 major versions...

## What it does

An audio effect device for Ableton Live 12 (Max 9) that strips silence from **arrangement audio clips by splitting them**. Sound regions stay exactly where they are in time; silent parts become empty space. Nothing moves. Audio passes through the device untouched.

## Install

```
npm run build
```

Drag `dist/StripSilence.amxd` onto the Master track (or any track). Requires Live 12 with Max for Live; the build reads Live's stock `Max Audio Effect.amxd` template (override the path with `STRIPSILENCE_TEMPLATE`).

## Display

The left side of the device is a custom display:

- **Preview** of the clip selected in the Arrangement or Detail view: its level envelope, the detected sound regions (full brightness) versus silence (dimmed), and a header with the clip name, region count and how much silence would go.
- **Drag on the waveform** to set the threshold. The red line follows the pointer (0.5 dB steps) and the Threshold dial follows it. Changing any dial updates the detected regions live, using the audio already loaded for the preview.
- **Progress** while Analyze or Strip Silence runs (clip counter, clip name, bar).
- **Results** when a job finishes (clips, regions, silence found or removed, skipped, time). After a strip the previewed clip no longer exists; select a clip to get a preview again.
- The footer shows status and errors. Colors follow the Live theme.

Looped clips are previewed too, but jobs still skip them.

## Usage

1. **Save your set.** Editing is not grouped for undo; undoing may take several Ctrl+Z steps.
2. Set the parameters.
3. Press **Analyze** for a dry run (reports regions and silence found, edits nothing).
4. Press **Strip Silence** to split the clips. The display shows progress and then the results, with a summary in the footer; per-clip details go to the Max window.

Whole clips are never deleted: a clip that is entirely below the threshold is skipped as a likely bad threshold or failed read.

## Parameters

| Parameter | Range | Default | Meaning |
|---|---|---|---|
| Threshold | -90..0 dB | -64 | RMS level (10 ms windows, max over channels) above which audio counts as sound |
| Min Silence | 20..5000 ms | 150 | Silent gaps shorter than this are kept (sound regions merged) |
| Min Sound | 0..2000 ms | 200 | Sound regions shorter than this are dropped |
| Pre | 0..500 ms | 40 | Padding kept before each region |
| Post | 0..2000 ms | 100 | Padding kept after each region |
| Scope | All Audio Tracks / Soloed Tracks | All | Which tracks are processed |

## Limitations (v1)

- Looped arrangement clips, non-WAV/AIFF files, and unwarped clips under tempo automation are skipped.
- Files with more than 2 channels are summed down to 2 for analysis.
- Undo may take several Ctrl+Z steps. Save before stripping.
- The threshold measures the raw file, before clip gain.

## Development

```
npm test      # unit tests for src/core.js and the build output
npm run build # writes dist/StripSilence.amxd
```

`src/core.js` is pure logic (no Max APIs); `src/device.js` is the Max/Live glue (engine, preview, jobs); `src/view.js` is the `v8ui` display (pure view, no LiveAPI). `tools/build.js` bundles core + device into a `v8.codebox`, core + view into the `v8ui`, and generates the patcher. See `docs/PLAN-UI.md` for the display spec.
