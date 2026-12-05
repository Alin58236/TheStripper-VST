const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

const workflow = read(".github/workflows/release.yml");
const iss = read("installer/windows/TheStripper.iss");
const notes = read(".github/release-notes.md");

const ASSETS = {
  windows: "TheStripper-{{VERSION}}-Windows-Setup.exe",
  macos: "TheStripper-{{VERSION}}-macOS.dmg",
  device: "TheStripper-{{VERSION}}-Device-Only.zip",
};

test("Windows installer is named with version and OS", () => {
  assert.match(iss, /^OutputBaseFilename=TheStripper-\{#AppVersion\}-Windows-Setup\r?$/m);
  assert.ok(workflow.includes("TheStripper-$env:VERSION-Windows-Setup.exe"), "smoke test uses the new name");
});

test("workflow produces and uploads the macOS and device assets under their new names", () => {
  assert.ok(workflow.includes('"dist/TheStripper-$VERSION-macOS.dmg"'));
  assert.ok(workflow.includes("TheStripper-$VERSION-Device-Only.zip"));
  assert.doesNotMatch(workflow, /TheStripper-Setup-|device\.zip|TheStripper-\$VERSION\.dmg/);
});

test("workflow prepends the filled-in notes template to the generated notes", () => {
  assert.ok(workflow.includes(".github/release-notes.md"));
  assert.match(workflow, /--generate-notes/);
  assert.match(workflow, /--notes(-file)? /);
});

test("notes template links each download button and table row to its asset", () => {
  for (const asset of Object.values(ASSETS)) {
    const url = `https://github.com/Alin58236/TheStripper-VST/releases/download/v{{VERSION}}/${asset}`;
    assert.ok(notes.includes(url), `missing direct link: ${url}`);
  }
});

test("button images exist, are SVG, and the template references them by absolute URL", () => {
  for (const os of ["windows", "macos"]) {
    const file = `docs/assets/download-${os}.svg`;
    assert.match(read(file).trimStart(), /^<svg[\s>]/, `${file} is an SVG`);
    assert.ok(notes.includes(`https://raw.githubusercontent.com/Alin58236/TheStripper-VST/main/${file}`), `notes use ${file}`);
  }
});

test("README shows the download buttons linking to the latest release", () => {
  const readme = read("README.md");
  assert.ok(readme.includes("docs/assets/download-windows.svg"));
  assert.ok(readme.includes("docs/assets/download-macos.svg"));
  assert.ok(readme.includes("https://github.com/Alin58236/TheStripper-VST/releases/latest"));
});
