const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.join(__dirname, "..");
const script = path.join(root, "installer", "macos", "detect-user-library.sh");
const fixtures = path.join(root, "installer", "test", "fixtures");
const SUBDIR = "Presets/Audio Effects/Max Audio Effect";

const toPosix = (p) => p.replace(/\\/g, "/");
const hasSh = spawnSync("sh", ["-c", "exit 0"]).status === 0;

// Fixtures are copied to a temp dir so touching mtimes never dirties the repo.
const work = fs.mkdtempSync(path.join(os.tmpdir(), "stripper-detect-"));
test.after(() => fs.rmSync(work, { recursive: true, force: true }));
fs.cpSync(fixtures, path.join(work, "fixtures"), { recursive: true });
const copy = (name) => toPosix(path.join(work, "fixtures", name));

function setMtime(file, stamp) {
  const result = spawnSync("touch", ["-t", stamp, file]);
  assert.equal(result.status, 0, `touch failed: ${result.stderr}`);
}

function detect(args, home) {
  const result = spawnSync("sh", [toPosix(script), ...args], {
    env: { ...process.env, HOME: home },
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.replace(/\r?\n$/, "");
}

const homeDir = toPosix(path.join(work, "home with space"));
// The shell may rewrite HOME (Git Bash maps C:/ to /c/), so expect what the shell itself sees.
const shellHome = (home) =>
  hasSh ? spawnSync("sh", ["-c", 'printf %s "$HOME"'], { env: { ...process.env, HOME: home }, encoding: "utf8" }).stdout : home;

test("relocated library with spaces in the path", (t) => {
  if (!hasSh) return t.skip("sh is not available");
  assert.equal(detect([copy("relocated")], homeDir), `/Volumes/Music Drive/My Ableton/User Library/${SUBDIR}`);
});

test("picks the most recently modified Library.cfg, not the highest version", (t) => {
  if (!hasSh) return t.skip("sh is not available");
  const multi = copy("multi");
  setMtime(`${multi}/Live 12.0.20/Library.cfg`, "202401010000");
  setMtime(`${multi}/Live 12.4.16/Library.cfg`, "202502010000");
  setMtime(`${multi}/Live 12.4.7/Library.cfg`, "202506010000");
  assert.equal(detect([multi], homeDir), `/Users/example/Newest/User Library/${SUBDIR}`);

  setMtime(`${multi}/Live 12.0.20/Library.cfg`, "202612010000");
  assert.equal(detect([multi], homeDir), `/Users/example/Oldest/User Library/${SUBDIR}`);
});

test("decodes XML entities and drops a trailing slash", (t) => {
  if (!hasSh) return t.skip("sh is not available");
  assert.equal(detect([copy("entities")], homeDir), `/Users/example/Tom & Jerry/User & Co Library/${SUBDIR}`);
});

test("no Library.cfg falls back to ~/Music/Ableton/User Library", (t) => {
  if (!hasSh) return t.skip("sh is not available");
  assert.equal(detect([copy("none")], homeDir), `${shellHome(homeDir)}/Music/Ableton/User Library/${SUBDIR}`);
});

test("missing prefs root falls back too", (t) => {
  if (!hasSh) return t.skip("sh is not available");
  assert.equal(detect([copy("does-not-exist")], homeDir), `${shellHome(homeDir)}/Music/Ableton/User Library/${SUBDIR}`);
});

test("default prefs root is $HOME/Library/Preferences/Ableton", (t) => {
  if (!hasSh) return t.skip("sh is not available");
  const home = toPosix(path.join(work, "home-default"));
  const prefs = path.join(home, "Library", "Preferences", "Ableton", "Live 12.4.16");
  fs.mkdirSync(prefs, { recursive: true });
  fs.copyFileSync(path.join(fixtures, "relocated", "Live 12.0.20", "Library.cfg"), path.join(prefs, "Library.cfg"));
  assert.equal(detect([], home), `/Volumes/Music Drive/My Ableton/User Library/${SUBDIR}`);
});
