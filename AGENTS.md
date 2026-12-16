# AGENTS.md — omarchy-ssh-manager

Maintenance notes for anyone (agent or human) editing this repo. The plugin is
built and working; this file covers what is *not* obvious from the code.
User-facing docs — install, keys, findings, IPC — live in `README.md`. Don't
duplicate them here.

## What it is

**Omarchy SSH Manager** (`shilai_li.ssh-manager`) — a bar glyph that opens the
hosts in `~/.ssh/config`, tells you what ssh will actually do with each one,
and edits the file. QML running inside the already-running `omarchy-shell`
Quickshell process. One kind: `bar-widget`.

Non-negotiables:

- **The system ssh client is the authority.** `ssh -G` resolves the config,
  `ssh -o BatchMode=yes` tests authentication, `ssh-add -l` reports the agent.
  Nothing here parses a key, opens a socket, or reimplements any part of SSH.
  The one thing this repo's parser does that ssh cannot is attribution: which
  *file* and *line* a value came from, and which entry shadowed which.
- **No credential, ever.** Every ssh invocation carries `BatchMode=yes`,
  `PasswordAuthentication=no` and `KbdInteractiveAuthentication=no`, so the
  client fails where it would prompt. Never add an option that weakens host
  key checking (`StrictHostKeyChecking`, `UserKnownHostsFile`), never read a
  private key, never pass a password to anything.
- **The file is the user's.** An edit rewrites the lines it must and copies
  every other byte through. Comments, unmanaged keywords and ordering survive.
  An edit made against a copy that has since changed on disk is refused, not
  applied: `config-write.sh` compares digests and the panel reloads.
- **Nothing is opened by name and trusted.** `~/.ssh/config` and everything it
  `Include`s live where anything running as the user can replace them. Every
  open goes through `sshm_check_file` in `bin/guard.sh` first — no symlink on
  the path, regular file, ours or root's, small enough. Never `mkdir -p`,
  never a `chmod` by pathname after the fact, never a `FileView` on a path
  outside our control.
- **Nothing runs without a ceiling.** Bytes, lines, line length, file count,
  `Include` depth, wall-clock, and a deadline that kills the whole process
  group. This runs inside a shell that stays up for the length of a login
  session; unbounded here means unbounded for days.
- **The socket is not the user.** Everything reachable over IPC takes only an
  exact, current, non-wildcard alias, `status` says as little as it can get
  away with, and the one action that touches the network asks in the panel.
- **No network without a gesture.** Opening the panel runs `scan.sh` and
  `agent.sh`; nothing touches the network until the user presses `t` or
  confirms the dialog a socket request raised.
- **Themed, never styled.** Zero hex literals, zero raw pixel sizes — only
  `Commons.Color.*` and `Style.*`. Qt 6.12 ships its own `Color` type, so a
  bare `Color.urgent` resolves to nothing and fails silently: colors come back
  undefined, and the panel throws on every frame. Import `qs.Commons as Commons`
  beside `import qs.Commons`, as `docs/omarchy-shell.md` requires.
- **Minimal is the feature.** No password storage, no SFTP, no SCP, no remote
  editing or monitoring, no embedded terminal. Ask before adding a surface.

## Layout

```
manifest.json         one kind, two settings: startHidden, hideWhileRecording
BarWidget.qml         owns the config text, the processes, the writes, IPC
Panel.qml             list + filter + key routing + the one confirmation dialog
Details.qml           one host in full (presentation only)
Editor.qml            the five-field form (presentation only)
SshConfig.js          pure: parse the include stream, edit one file's text
Diagnostics.js        pure: read ssh's answers, roll them into findings
bin/guard.sh          sourced by all of them: path checks, ceilings, deadlines
bin/config-read.sh    ~/.ssh/config, if it is safe to read, plus its digest
bin/config-write.sh   replace it as a 0600 transaction, against that digest
bin/scan.sh           the config as ssh reads it, Includes expanded in place
bin/effective.sh      ssh -G, plus which identity files exist and their fingerprints
bin/probe.sh          TCP reachability and authentication, without a session
bin/agent.sh          ssh-add -l, bounded, with its exit status intact
bin/results.sh        the last test of each host, remembered across restarts
bin/history.sh        which hosts were launched, newest first, for the list order
bin/recording.sh      whether a screen recorder runs, for hiding
bin/setting.sh        save one of this widget's two settings through omarchy-bar
bin/clipboard.sh      the clipboard's text for one paste, bounded, via wl-paste
test/test.sh          everything, under plain node
```

The `.js` files stay **Qt- and locale-free** so the suite runs under `node`.
The `.sh` files are the only things that touch ssh or the filesystem. QML
paints and routes keys, and does neither.

## Ground truth — read it, don't guess

| What | Path |
|---|---|
| Shell source / UI kit / theme singletons | `/usr/share/omarchy/shell/{,Ui/,Commons/}` |
| Plugin contract + IPC table | `/usr/share/omarchy/shell/README.md` |
| Bar host (`bar.*` API) | `/usr/share/omarchy/shell/plugins/bar/Bar.qml` |
| Row/cursor idiom for lists | `shell/plugins/panels/bluetooth/Panel.qml` |
| Type-to-filter key handling | `shell/plugins/emojis/Emojis.qml`, `plugins/menu/Menu.qml` |
| A plugin shipping its own script | `shell/plugins/clipboard/capture.sh` |
| ssh's own rules | `ssh_config(5)` — first value wins, `Include` is in-place |

## Architecture invariants

**`ssh -G` decides, the parser attributes.** Anything of the form "what will
ssh use" must come from `effective.sh`. `SshConfig.effectiveFor` exists for the
questions `ssh -G` cannot answer — which file, which line, what lost — and its
answer is never shown as *the* value.

**Order is meaning.** `scan.sh` emits the config in ssh's reading order with an
`F` record per file, re-emitting `F` after an `Include` returns so the lines
below it are attributed to the right file. Without that, every keyword under an
Include is blamed on the included file, and every override report is wrong.
There is a test for exactly this.

**Everything is a positional argument.** Host names and paths reach the scripts
as `"$@"`, never spliced into a command string, and the scripts never `eval`.
A `Host` entry is user data; a config can name a file `$(rm -rf ~)`.

**Word splitting is not path splitting.** Include globs expand with `IFS`
empty, or a path with a space in it silently becomes two paths that do not
exist. Same reason `read -r` and `[ -f "$file" ]` are quoted everywhere.

**A block ends before the next block's comment.** The comment paragraph above a
`Host` line introduces *that* block. `blockEnd` backs up over it, which is what
makes add-then-remove a byte-for-byte round trip — the property the file
surgery is really judged on, and a test asserts it against a realistic file.

**New entries go above the first wildcard block.** ssh takes the first value it
obtains, so an entry appended after `Host *` loses every keyword that block
sets. `insertionIndex` is not a cosmetic choice.

**There is no FileView, on purpose.** A `FileView` reads the path it is given
before anything gets to say whether that path is a file worth opening, which is
the whole problem with `~/.ssh/config`. Reads go through `config-read.sh` and
come back as bytes on stdout plus `S/R/D/V` records on stderr; writes go through
`config-write.sh` with the new text length-prefixed on stdin. `watchChanges` is
replaced by a `--stat` poll that runs only while the panel is open and reloads
when the `size:inode:mtime` is not the one we last read.

**The digest is the version.** `configDigest` is what the copy in memory was
read at, and every write is made against it. An empty `configDigest` means the
file could not be read, and a write is then refused outright — writing on top of
something we never saw is how an edit eats a file. A `conflict` back from
`config-write.sh` is not an error to retry through; the other writer wins.

**The length prefix is not decoration.** QML holds the write pipe open for the
life of the session, so a helper waiting for end-of-file waits forever. The
count is UTF-8 bytes (`SshConfig.utf8Length`), because that is what Qt puts on
the pipe — not JavaScript's UTF-16 code units. And it goes over stdin rather
than argv because `/proc/<pid>/cmdline` is world-readable.

**Everything runs through `/usr/bin/bash` with a fixed PATH.** `root.script()`
builds every command, `trustedEnv` sets `PATH=/usr/bin:/bin`, and `guard.sh`
sets the same PATH again for anything run by hand. The one exception is the
terminal launched by `connectTo`, which resolves its three binaries through the
trusted PATH and then hands the user's own environment to the terminal — their
PATH is theirs to have inside their own shell, it just does not get to decide
what `ssh` means here.

**One dialog, two questions.** `Panel.confirming` is `{ kind, name }` for both
the removal and an IPC-requested test. A keystroke test runs immediately — the
keystroke *is* the gesture — but a name arriving on the socket raises the panel
and asks. A request that is never agreed to is cleared when the panel closes.

**Unknown is a state.** An untested host is `–`, not `✓`. `parseProbe` sets
`tested` only when a record actually arrived, and every checklist row
distinguishes "we asked and it failed" from "we never asked".

**Hiding is about the screen, never about ssh.** `hidden` on BarWidget takes
users, addresses, ports, key paths and the agent socket off what is drawn —
through `Diagnostics.displayName`, `MASK`, `maskText` and `findings(…,
hidden)` — and changes nothing that is run. The alias stays visible unless it
is itself an address. A new view that shows a value from the config or from
ssh has to decide what it shows while hidden; `secretsFor` is the list of what
gives a host away. A recording locks hiding on, and the socket can only hide:
showing is for the person at the keyboard.

**A remembered result is an old answer, not a new one.** The last test of each
host is kept by `bin/results.sh` under `$XDG_STATE_HOME/shilai_li.ssh-manager/`
so a shell restart does not turn every host back into `–`. It is never a
reason to touch the network: it is shown with its age, dropped after 30 days,
and forgotten when its host is edited or removed, and only `t` asks the host
again. The file holds alias, outcome codes and time — never ssh's message,
which can quote an address — and `parseResults` re-validates every field,
because the file is as writable by a local peer as `~/.ssh/config` is.

**A launch history only reorders; it never launches.** `bin/history.sh` keeps
the alias and time of the last 50 launches under
`$XDG_STATE_HOME/shilai_li.ssh-manager/history`, and the list sorts by it,
newest first, with the unused hosts in the order the config declares them,
hosts known to be unreachable from their last test below the rest of the
concrete hosts, and the wildcard blocks still at the bottom. Like the
remembered results, the
store is a preference and not a launch vector: `parseHistory` re-validates
every field, a name that is no longer in the configuration is ignored, and
the name that is connected to still comes from `knownAlias` against the
configuration as it stands. A launch updates the in-memory list before the
write lands, so the next open is ordered even if the store refuses. Only hosts
still in the configuration are written back, so a removed or renamed host is
not remembered under its old name.

**Shape carries status, not only color.** Themes may define `urgent` as any
color, and several map it to the same hue as the accent. The row squares and
the checklist discs both carry the checklist glyphs (`– ✓ ! ✗`), which are
distinct without color; there is a test asserting they stay distinct.

**The panel owns the cursor and nothing else.** Every host, probe and write
lives on `BarWidget.qml`; `Panel`, `Details` and `Editor` are read-outs that
call back into it. A bar surface exists per monitor, so anything the panel
owned would be state two monitors could disagree about.

**`bar` is a facade, not the Bar.** What gets injected is a `PluginBarApi`
(`shell/Ui/PluginBarApi.qml`): presentation state mirrored as plain properties,
operations delegated through scoped callbacks. First-party panels get the real
`Bar.qml` and can write its properties; a plugin cannot. Anything shared and
mutable is exposed there **readonly** with a `setX()` beside it —
`centerHoverRevealSuppressed` / `setCenterHoverRevealSuppressed()` is the one
this plugin touches. Assigning to a readonly QML property throws a `TypeError`
rather than failing quietly, and the throw takes out the rest of the calling
function, so **call the setter and feature-test it with `typeof … ===
"function"`**, never `"name" in bar` — the `in` check passes on a readonly
property and tells you nothing.

**Closing may not depend on anything.** `close()` hides first and does the rest
after. The panel is a full-screen layer-shell surface holding keyboard focus:
anything that throws ahead of `controller.hide()` strands the user behind a
surface that eats every key and click, including the escape and the
outside-click that would have dismissed it, and the bar reads as frozen.
Omarchy 4.0.3 turned `centerHoverRevealSuppressed` readonly and did exactly
that. Order the function so the release is unconditional.

**A text field is a clipboard reader.** Every writable Qt `TextInput` reads
the whole clipboard on every `QClipboard::dataChanged`, whatever its visibility
or focus, just to keep `canPaste` current, and Qt's Wayland read has a
per-chunk timeout but no byte cap or overall deadline — in the shell's own
process. So no field here is ever writable to Qt. The editor's fields are
`readOnly: true` for good; `Editor.edit` makes the insertions and deletions by
hand, cursor movement, selection and copy stay native, and the cursor is a
`cursorDelegate` because Qt stops painting its own on a read-only field. A
paste is the one read of the clipboard, and it goes through
`bin/clipboard.sh`: on the keystroke, in its own process, capped at
`SSHM_MAX_PASTE_BYTES` and under a deadline. The editor is also
`Loader`-built only while it is on screen. Never set `readOnly: false`, or
`activeFocus`-gate it, on any text field in this plugin; that was tried, and
the focused field was still a receiver.

**Keys are handled by hand, not by `PanelKeyCatcher`.** Typing filters the
list, and the catcher's `h j k l x` bindings would make half the alphabet
impossible to type. `Panel.handleKey` returns `false` for anything it does not
claim, which is how the editor's text fields keep working while the panel item
still has `Keys.priority: Keys.BeforeItem`.

## Style rules

| Do | Don't |
|---|---|
| `Commons.Color.foreground/.accent/.urgent/.popups.*` | any hex literal |
| `Style.space(12)`, `Style.font.caption…subtitle` | raw pixels, `pixelSize: 14` |
| `Style.cornerRadius` (may be `0`), `CursorSurface` | always-rounded, hand-rolled hover fills |
| `bar ? bar.foreground : Commons.Color.foreground` | assuming `bar` is set at construction |
| `import qs.Commons as Commons` beside `import qs.Commons` | bare `Color.*` |
| explicit `Keys.onTabPressed` handlers | `KeyNavigation`, which qmllint cannot check here |

Comment *why*, not *what*, in full sentences — match the shell's habit of a few
lines above a block explaining the trade-off.

## Dev workflow

```bash
cp -r . ~/.config/omarchy/plugins/shilai_li.ssh-manager   # no symlinks; validator rejects them
omarchy plugin validate ~/.config/omarchy/plugins/shilai_li.ssh-manager

QT_FORCE_STDERR_LOGGING=1 /usr/lib/qt6/bin/qmllint -I /usr/share/omarchy/shell BarWidget.qml
/usr/lib/qt6/bin/qmlformat Panel.qml > /dev/null    # pure syntax gate

bash test/test.sh
omarchy-shell shilai_li.ssh-manager status          # JSON smoke test
```

**Back up `~/.ssh/config` before testing an edit path by hand**, and diff it
afterwards. `bash -c 'node -e ...'` against the real file is the cheapest way
to check a round trip without writing anything:

```bash
node -e 'const C=require("./SshConfig.js"),fs=require("fs");
const o=fs.readFileSync(process.env.HOME+"/.ssh/config","utf8");
const a=C.upsertHost(o,{Host:"tmp",HostName:"h",User:"",Port:"",IdentityFile:""},"");
console.log(C.removeHost(a.text,"tmp").text===o)'
```

Saving under `~/.config/omarchy/plugins/` hot-reloads QML. **Three things do
not hot-reload:** an already-bound `IpcHandler` target, an imported `.js` file
(the engine keeps the parsed copy), and anything cached from a previous plugin
version. All three need `omarchy-restart-shell`, so any change to `*.js`
requires a restart before it is what you are looking at.

**Reading qmllint output:** `qs.Commons` / `qs.Ui` can't resolve outside
Quickshell, so every file emits a cascade of `[import]`, `[unqualified]`,
`[unresolved-type]`, `[missing-property]`, `[required]`,
`[signal-handler-parameters]`, `[inheritance-cycle]`. That is noise — the
shipped built-ins emit the same. Compare *categories* against a built-in, not
counts; a category yours emits that theirs doesn't is worth chasing. That is
how `KeyNavigation` was found to be uncheckable here and replaced.

Shell-side errors go to the `omarchy-shell` journal — check there first when a
widget silently fails to appear.

## Rules for agents

1. Read the real file before writing. `ssh_config(5)` and the shell's own
   panels answer most "how should this behave".
2. No new dependencies. QML + Quickshell + the shell's singletons + OpenSSH,
   and `wl-paste` for a paste only — Omarchy's own clipboard plugin depends on
   it, and without it a paste reports that it is missing.
3. Plugins run unsandboxed. This plugin writes three files and no others:
   `~/.ssh/config`, only through `SshConfig.upsertHost`/`removeHost`; the
   remembered results, only through `bin/results.sh`; and the launch history,
   only through `bin/history.sh`. Its two settings live in the shell's
   `shell.json` and are changed only by `omarchy-bar set`, through
   `bin/setting.sh`, which accepts nothing but those two keys as booleans. No
   network, no `sudo`, no writes anywhere else, ever.
4. Never weaken an ssh option to make a test pass. If a probe cannot answer
   safely, it reports `unknown`.
5. Any new open, spawn or capture goes through `bin/guard.sh`. If a new script
   needs a ceiling that is not there, add the constant next to the others
   rather than inventing a local one, and do not make ceilings settable from
   the environment.
6. Before declaring done: `omarchy plugin validate` clean, qmllint categories
   match a built-in, `bash test/test.sh` green, add-edit-remove leaves a real
   `~/.ssh/config` byte-identical, the panel opens on a machine with no
   `~/.ssh/config` at all, and `t` on an unreachable host reports it without
   hanging the shell.
