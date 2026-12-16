// Reading what ssh told us, and turning it into findings.
//
// Qt- and locale-free so test/diagnostics-test.js can run it under plain
// node. Three parsers — one per record stream produced by bin/effective.sh,
// bin/probe.sh and `ssh-add -l` — and the rollup that turns them into the
// checklist the details view paints.
//
// Every claim made here traces back to something ssh itself said. Where ssh
// said nothing, the state is "unknown" and is drawn as a dash: an untested
// host is not a broken one, and a plugin that guesses is worse than one that
// admits it has not looked.

var STATE_OK = "ok"
var STATE_BAD = "bad"
var STATE_WARN = "warn"
var STATE_UNKNOWN = "unknown"

var GLYPHS = { ok: "✓", bad: "✗", warn: "!", unknown: "–" }

// The mark in front of a list row. Shape carries the meaning, not just color:
// a theme is free to define `urgent` as any color it likes — several make it
// the same green as the accent — and a status nobody can tell apart is not a
// status.
var DOTS = { ok: "●", bad: "✕", warn: "◑", unknown: "○" }

function glyphFor(state) { return GLYPHS[state] || GLYPHS.unknown }

function dotFor(state) { return DOTS[state] || DOTS.unknown }

function trim(value) {
  return String(value === undefined || value === null ? "" : value).replace(/^\s+|\s+$/g, "")
}

function records(text) {
  var out = []
  var lines = String(text === undefined || text === null ? "" : text).split("\n")
  for (var i = 0; i < lines.length; i++) {
    var tab = lines[i].indexOf("\t")
    if (tab < 0) continue
    out.push({ kind: lines[i].slice(0, tab), payload: lines[i].slice(tab + 1) })
  }
  return out
}

// --------------------------------------------- what the file helpers reported

// bin/config-read.sh and bin/config-write.sh answer in the same four records:
// what happened, why when it went wrong, the digest of the bytes, and a cheap
// identity for noticing that something else has edited the file since.
//
// The digest is the version an edit was made against. A write hands it back,
// and a write whose digest no longer matches what is on disk is refused
// rather than applied: the file belongs to the user, and something else
// having edited it is a reason to reload, never a reason to overwrite.
function parseIoStatus(text) {
  var result = { state: "", reason: "", digest: "", identity: "" }
  var list = records(text)

  for (var i = 0; i < list.length; i++) {
    if (list[i].kind === "S") result.state = trim(list[i].payload)
    else if (list[i].kind === "R") result.reason = trim(list[i].payload)
    else if (list[i].kind === "D") result.digest = trim(list[i].payload)
    else if (list[i].kind === "V") result.identity = trim(list[i].payload)
  }

  // A helper that said nothing at all did not succeed, whatever else happened
  // to it. Treating silence as success is how a failed write gets reported as
  // a saved one.
  if (result.state === "") {
    result.state = "rejected"
    if (result.reason === "") result.reason = "the helper returned nothing"
  }
  return result
}

// A value out of the config, made safe to put in a sentence.
//
// Host names are the user's own text, and this plugin quotes them back —
// most sharply in the removal confirmation, which is the one place a misread
// name costs somebody a block of their file. Control characters and the
// Unicode bidi overrides can make a line on screen read as something other
// than what it says, so they come out, and a name long enough to push the
// dialog's buttons off the card is cut.
function plainLabel(value, max) {
  var text = String(value === undefined || value === null ? "" : value)
  var limit = max === undefined ? 64 : max
  var out = ""

  for (var i = 0; i < text.length; i++) {
    var code = text.charCodeAt(i)
    if (code < 32 || code === 127 || (code >= 128 && code <= 159)) {
      out += " "
      continue
    }
    // Zero-width and directional formatting: invisible on their own, and able
    // to reorder everything around them.
    if (code >= 0x200b && code <= 0x200f) continue
    if (code >= 0x202a && code <= 0x202e) continue
    if (code >= 0x2066 && code <= 0x2069) continue
    if (code === 0xfeff || (code >= 0xfff9 && code <= 0xfffb)) continue
    out += text.charAt(i)
  }

  out = trim(out.replace(/\s+/g, " "))
  if (out.length > limit) out = out.slice(0, limit > 0 ? limit - 1 : 0) + "…"
  return out
}

// Text from the clipboard, made fit for one editor field.
//
// It was put there by another program. A field is one line, and a copied line
// usually brings its newline along; the bidi overrides would make the field
// show something other than what will be saved. The same characters come out
// as from a label, with no length cut: bin/clipboard.sh already refused
// anything longer than a field could hold.
function pastedText(value) {
  return plainLabel(value, Infinity)
}

// ------------------------------------------------------------- ssh -G output

// `ssh -G` prints one lowercase keyword per line, and repeats a few of them
// (identityfile, localforward). Keeping every occurrence is what lets the
// identity plan below show the order ssh will try.
function parseEffective(text) {
  var result = { ok: false, values: {}, identities: [], error: "", loaded: false }
  var list = records(text)

  for (var i = 0; i < list.length; i++) {
    var record = list[i]

    if (record.kind === "G") {
      result.ok = trim(record.payload) === "ok"
      result.loaded = true
      continue
    }

    if (record.kind === "C") {
      var body = trim(record.payload)
      if (body === "") continue
      var space = body.indexOf(" ")
      var key = space < 0 ? body : body.slice(0, space)
      var value = space < 0 ? "" : trim(body.slice(space + 1))
      var slot = ":" + key.toLowerCase()
      if (!result.values[slot]) result.values[slot] = []
      result.values[slot].push(value)
      continue
    }

    if (record.kind === "I") {
      var parts = record.payload.split("\t")
      result.identities.push({
        path: parts[0] || "",
        exists: parts[1] === "yes",
        fingerprint: trim(parts[2] || "")
      })
      continue
    }

    if (record.kind === "X") {
      result.error = result.error === "" ? trim(record.payload) : result.error + " " + trim(record.payload)
    }
  }

  return result
}

function effectiveValue(effective, key, fallback) {
  var list = effective && effective.values ? effective.values[":" + String(key).toLowerCase()] : null
  return list && list.length > 0 ? list[0] : (fallback === undefined ? "" : fallback)
}

function effectiveList(effective, key) {
  var list = effective && effective.values ? effective.values[":" + String(key).toLowerCase()] : null
  return list ? list.slice(0) : []
}

// ------------------------------------------------------------- probe output

function parseProbe(text) {
  var result = { tcp: "", auth: "", message: "", tested: false }
  var list = records(text)

  for (var i = 0; i < list.length; i++) {
    var record = list[i]
    if (record.kind === "T") { result.tcp = trim(record.payload); result.tested = true }
    else if (record.kind === "A") { result.auth = trim(record.payload); result.tested = true }
    else if (record.kind === "M") result.message = trim(record.payload)
  }

  return result
}

// ---------------------------------------------------------------- ssh-agent

// `ssh-add -l` says everything in its exit code: 0 listed keys, 1 an agent
// with nothing in it, 2 no agent to talk to. The text is only there to name
// the keys.
function parseAgent(text, exitCode) {
  var result = { running: false, keys: [], message: "", checked: true }
  var code = Number(exitCode)

  if (code === 2) {
    result.message = "no agent (SSH_AUTH_SOCK unset or dead)"
    return result
  }

  result.running = true
  if (code === 1) {
    result.message = "agent running, no keys loaded"
    return result
  }

  var lines = String(text === undefined || text === null ? "" : text).split("\n")
  for (var i = 0; i < lines.length; i++) {
    var line = trim(lines[i])
    if (line === "") continue

    // "256 SHA256:xxxx a comment with spaces (ED25519)"
    var match = line.match(/^(\d+)\s+(\S+)\s+(.*?)\s*(?:\(([^()]+)\))?$/)
    if (!match) continue
    result.keys.push({
      bits: match[1],
      fingerprint: match[2],
      comment: trim(match[3]),
      type: match[4] || ""
    })
  }

  return result
}

function agentHasFingerprint(agent, fingerprint) {
  if (!agent || !fingerprint) return false
  for (var i = 0; i < agent.keys.length; i++) {
    if (agent.keys[i].fingerprint === fingerprint) return true
  }
  return false
}

// --------------------------------------------------------- the identity plan

// Which agent ssh asks for this host. `IdentityAgent` overrides SSH_AUTH_SOCK
// and `none` turns the agent off, so the keys `ssh-add -l` listed belong to a
// host only when it says neither. Returns "" for the session's agent, "none",
// or the socket the host names instead — one agent.sh never asked.
function identityAgent(effective) {
  var value = effectiveValue(effective, "identityagent", "")
  if (value === "" || value === "SSH_AUTH_SOCK" || value === "$SSH_AUTH_SOCK") return ""
  if (value.toLowerCase() === "none") return "none"
  return value
}

function hostAgent(effective, agent) {
  return identityAgent(effective) === "" ? agent : null
}

// What ssh will actually reach for, in order: the identity files it was told
// about that exist on disk, then whatever the agent is holding. An identity
// file that is configured but missing is the single most common reason a
// connection that "should work" does not, so it is kept in the list and
// marked rather than filtered out.
function identityPlan(effective, agent, configuredPaths, home) {
  var plan = []
  agent = hostAgent(effective, agent)
  var identities = effective && effective.identities ? effective.identities : []
  var configured = configuredPaths || []

  for (var i = 0; i < identities.length; i++) {
    var identity = identities[i]
    var explicit = false
    for (var c = 0; c < configured.length; c++) {
      if (samePath(configured[c], identity.path, home)) explicit = true
    }
    // The six default key names ssh always tries are noise unless they exist
    // or the user named them.
    if (!identity.exists && !explicit) continue

    plan.push({
      source: "file",
      path: identity.path,
      exists: identity.exists,
      explicit: explicit,
      fingerprint: identity.fingerprint,
      loaded: agentHasFingerprint(agent, identity.fingerprint)
    })
  }

  if (agent && agent.running) {
    for (var k = 0; k < agent.keys.length; k++) {
      var key = agent.keys[k]
      var already = false
      for (var p = 0; p < plan.length; p++) if (plan[p].fingerprint === key.fingerprint) already = true
      if (already) continue
      plan.push({
        source: "agent",
        path: key.comment || key.fingerprint,
        exists: true,
        explicit: false,
        fingerprint: key.fingerprint,
        loaded: true,
        type: key.type
      })
    }
  }

  return plan
}

// `~` is the only expansion worth undoing here: ssh -G reports absolute
// paths while the config file usually says ~/.ssh/something.
function samePath(a, b, home) {
  return normalizePath(a, home) === normalizePath(b, home)
}

function normalizePath(value, home) {
  var path = trim(value)
  var base = trim(home)
  if (path.indexOf("~/") === 0 && base !== "") path = base + path.slice(1)
  return path.replace(/\/+$/, "")
}

function shortenPath(value, home) {
  var path = trim(value)
  var base = trim(home)
  if (base !== "" && path.indexOf(base + "/") === 0) return "~" + path.slice(base.length)
  return path
}

// ---------------------------------------------------------------- checklist

function reachableState(probe) {
  if (!probe || !probe.tested) return { state: STATE_UNKNOWN, detail: "not tested" }
  if (probe.tcp === "ok") return { state: STATE_OK, detail: "" }
  if (probe.tcp === "proxy") return { state: STATE_UNKNOWN, detail: "reached through a proxy" }
  if (probe.tcp === "fail") return { state: STATE_BAD, detail: "no TCP connection" }
  return { state: STATE_UNKNOWN, detail: "" }
}

function authState(probe) {
  if (!probe || !probe.tested || probe.auth === "") return { state: STATE_UNKNOWN, detail: "not tested" }
  if (probe.auth === "ok") return { state: STATE_OK, detail: "" }
  if (probe.auth === "denied") return { state: STATE_BAD, detail: "key refused" }
  if (probe.auth === "hostkey") return { state: STATE_BAD, detail: "host key verification failed" }
  if (probe.auth === "unreachable") return { state: STATE_BAD, detail: "host not reachable" }
  return { state: STATE_BAD, detail: "failed" }
}

// There is no agent row. An agent is one place a key can come from, not a
// requirement: a user who keeps keys on disk and never runs one has nothing
// wrong, and a ✗ on every host would teach them to ignore the ✗ that does
// matter. Where the agent counts, it counts through this row.
function keyState(plan, effective) {
  var usable = 0
  var loaded = 0
  var missing = 0

  for (var i = 0; i < plan.length; i++) {
    if (plan[i].source === "file" && !plan[i].exists) { missing++; continue }
    usable++
    if (plan[i].loaded) loaded++
  }

  if (loaded > 0) return { state: STATE_OK, detail: "in the agent" }
  if (usable > 0) return { state: STATE_OK, detail: "on disk" }
  // An agent we did not ask may well hold the key — a configured IdentityFile
  // is often only the public half that picks one out of it.
  var other = identityAgent(effective)
  if (other !== "" && other !== "none") return { state: STATE_UNKNOWN, detail: "in IdentityAgent" }
  if (missing > 0) return { state: STATE_BAD, detail: "configured key is missing" }
  return { state: STATE_BAD, detail: "no key on disk or in an agent" }
}

function configState(effective) {
  if (!effective || !effective.loaded) return { state: STATE_UNKNOWN, detail: "" }
  if (effective.ok) return { state: STATE_OK, detail: "" }
  return { state: STATE_BAD, detail: effective.error || "ssh could not parse the configuration" }
}

function checklist(context) {
  var effective = context ? context.effective : null
  var probe = context ? context.probe : null
  var plan = context ? (context.plan || []) : []

  return [
    label("Host reachable", reachableState(probe)),
    label("Key available", keyState(plan, effective)),
    label("Authentication", authState(probe)),
    label("Config valid", configState(effective))
  ]
}

function label(text, result) {
  return { label: text, state: result.state, detail: result.detail, glyph: glyphFor(result.state) }
}

// ------------------------------------------------------------------ findings
//
// The things worth telling the user without being asked. Each one names what
// is wrong and where, and none of them is inferred from something we did not
// actually check.
function findings(host, effective, agent, probe, duplicates, home, hidden) {
  var out = []
  var i

  if (!host) return out

  if (host.duplicate) {
    out.push({ level: STATE_WARN, text: "Declared more than once — ssh uses the first value for each keyword" })
  }

  for (i = 0; i < (duplicates || []).length; i++) {
    var duplicate = duplicates[i]
    if (duplicate.pattern !== host.name) continue
    var places = []
    for (var p = 0; p < duplicate.places.length; p++) {
      places.push(shortenPath(duplicate.places[p].file, home) + ":" + duplicate.places[p].line)
    }
    out.push({ level: STATE_WARN, text: "Host " + duplicate.pattern + " declared at " + places.join(", ") })
  }

  var shadowed = host.shadowed || []
  for (i = 0; i < shadowed.length; i++) {
    var entry = shadowed[i]
    // A catch-all losing to a host that names itself is ssh working exactly
    // as intended — reporting it would bury the real conflicts under one
    // line per keyword `Host *` happens to set.
    if (entry.pattern === "*") continue
    out.push({
      level: STATE_WARN,
      text: entry.key + " " + (hidden ? MASK : entry.value) + " in " + shortenPath(entry.file, home) + ":" + entry.line
        + " is ignored — " + entry.winnerPattern + " already set " + (hidden ? MASK : entry.winnerValue)
    })
  }

  var identities = effective && effective.identities ? effective.identities : []
  var configured = host.identityFiles || []
  for (i = 0; i < identities.length; i++) {
    if (identities[i].exists) continue
    var named = false
    for (var c = 0; c < configured.length; c++) {
      if (samePath(configured[c], identities[i].path, home)) named = true
    }
    if (!named) continue
    out.push({ level: STATE_BAD, text: "IdentityFile " + shortenPath(identities[i].path, home) + " does not exist" })
  }

  if (effective && effective.loaded && !effective.ok) {
    out.push({ level: STATE_BAD, text: effective.error || "ssh could not parse the configuration" })
  }

  if (probe && probe.tested && probe.auth !== "ok" && probe.message !== "") {
    out.push({ level: STATE_BAD, text: probe.message })
  }

  // No agent is only worth saying where this host asked for one. ssh forwards
  // whatever SSH_AUTH_SOCK names unless IdentityAgent replaced it, so that is
  // the one case agent.sh's answer covers.
  if (effectiveValue(effective, "forwardagent", "no") === "yes" && identityAgent(effective) === ""
      && agent && agent.checked && !agent.running) {
    out.push({ level: STATE_WARN, text: "ForwardAgent is on, but there is no ssh-agent to forward" })
  }

  if (hidden) {
    var secrets = secretsFor(host, effective, home)
    for (i = 0; i < out.length; i++) out[i] = { level: out[i].level, text: maskText(out[i].text, secrets) }
  }

  return out
}

// ----------------------------------------------------------------- list view

// The one line under each host name in the list.
function hostSubtitle(host) {
  if (!host) return ""
  var target = host.hostName || host.name
  return host.user ? host.user + "@" + target : target
}

// What the list says beside a host, which is nothing unless something is
// wrong. The status square already shows how the last test went; a working
// host does not need a sentence saying so, and how old an answer is belongs
// in the details, beside the button that refreshes it.
function rowProblem(host, probe) {
  if (!host || host.wildcard || !probe || !probe.tested) return ""
  if (probe.auth === "ok") return ""
  if (probe.auth === "denied") return "Key refused"
  if (probe.auth === "hostkey") return "Host key changed"
  if (probe.tcp === "fail" || probe.auth === "unreachable") return "Unreachable"
  if (probe.auth === "error") return "Error"
  return ""
}

// The dot in front of a row: filled once we know the host answers, hollow
// until then, and never green-by-default.
function hostState(probe) {
  if (!probe || !probe.tested) return STATE_UNKNOWN
  if (probe.auth === "ok") return STATE_OK
  if (probe.auth === "" && probe.tcp === "ok") return STATE_OK
  if (probe.tcp === "ok") return STATE_WARN
  return STATE_BAD
}

// -------------------------------------------------------------- hiding
//
// Hiding is for a screen somebody else can see: a call, a stream, a recording.
// It takes off the screen what says where a host is and who you are on it —
// user, address, port, key paths, the agent socket — and keeps the alias, the
// test result and the file and line, because without them the panel cannot
// be used. Nothing about connecting changes; only what is drawn.
//
// The masks are a fixed length, so the length of a name gives nothing away.

var MASK = "••••••••"
var MASKED_TARGET = "••••••@••••••••"

// An alias that is itself an address — `Host 192.168.1.10` — would show the
// very thing being hidden, so it is shown as a number instead. Patterns made
// of address parts (`10.0.*`) count too: they name a network.
function looksLikeAddress(name) {
  var s = trim(name)
  if (/^[0-9]{1,3}(\.[0-9]{1,3}){3}$/.test(s)) return true
  if (s.indexOf(":") >= 0 && /^[0-9a-fA-F:.%\[\]]+$/.test(s)) return true
  if (/[0-9]/.test(s) && /^[0-9.*?:\[\]]+$/.test(s) && /[.:]/.test(s)) return true
  return false
}

// `number` is the host's place in the whole ordered list, not the filtered
// one, so "host 3" stays host 3 while a filter is typed.
function displayName(host, hidden, number) {
  if (!host) return ""
  if (hidden && looksLikeAddress(host.name)) return (host.wildcard ? "pattern " : "host ") + number
  return plainLabel(host.name, 96)
}

// Every value of this host that would give it away, in the forms it can
// appear in text: as written in the config, as ssh resolved it, and with the
// home directory shortened to ~.
function secretsFor(host, effective, home) {
  var out = []
  function add(value) {
    value = trim(value)
    if (value.length >= 3 && out.indexOf(value) < 0) out.push(value)
    var short = shortenPath(value, home)
    if (short.length >= 3 && out.indexOf(short) < 0) out.push(short)
  }
  if (host) {
    add(host.hostName)
    add(host.user)
    add(host.proxy)
    var files = host.identityFiles || []
    for (var i = 0; i < files.length; i++) add(files[i])
  }
  if (effective) {
    add(effectiveValue(effective, "hostname", ""))
    add(effectiveValue(effective, "user", ""))
    add(effectiveValue(effective, "proxyjump", ""))
    add(effectiveValue(effective, "identityagent", ""))
    var identities = effective.identities || []
    for (var j = 0; j < identities.length; j++) add(identities[j].path)
  }
  return out
}

// Text that came from ssh or from the config, with this host's own values
// masked and any address ssh quoted on its own masked too. Longest first, so
// a path is masked whole before a shorter value inside it is.
function maskText(text, secrets) {
  var out = String(text === undefined || text === null ? "" : text)
  var list = (secrets || []).slice().sort(function(a, b) { return b.length - a.length })
  for (var i = 0; i < list.length; i++) out = out.split(list[i]).join(MASK)
  out = out.replace(/\b[0-9]{1,3}(\.[0-9]{1,3}){3}\b/g, MASK)
  out = out.replace(/\bport [0-9]+/gi, function(match) { return match.slice(0, 5) + MASK })
  out = out.replace(/\b[0-9a-fA-F]{0,4}(:[0-9a-fA-F]{0,4}){2,7}\b/g, function(match) {
    return /[0-9a-fA-F]/.test(match) ? MASK : match
  })
  return out
}

// ------------------------------------------------------ remembered results
//
// The last test of each host, kept across shell restarts by bin/results.sh.
// One line per host: `R <unix-seconds> <tcp> <auth> <alias>`, tab-separated,
// alias last. Only outcome codes are kept — never ssh's message, which can
// quote an address — and every field is checked on the way back in, because
// the file is somewhere anything running as this user can write.

var RESULT_MAX_AGE = 30 * 24 * 3600
var RESULT_MAX_COUNT = 1024
var TCP_CODES = ["ok", "fail", "proxy", "unknown", ""]
var AUTH_CODES = ["ok", "denied", "hostkey", "unreachable", "error", ""]

function validAlias(name) {
  return typeof name === "string" && name.length > 0 && name.length <= 256 && !/[\s\u0000-\u001f\u007f]/.test(name)
}

// Only tested hosts with a time, and only the aliases still in the config:
// a host that was removed should not be remembered on its behalf.
function serializeResults(probes, aliases) {
  var keep = null
  if (aliases) {
    keep = {}
    for (var a = 0; a < aliases.length; a++) keep[":" + aliases[a]] = true
  }
  var lines = []
  for (var key in probes) {
    if (lines.length >= RESULT_MAX_COUNT) break
    var probe = probes[key]
    var alias = key.slice(1)
    if (!probe || !probe.tested || !(probe.at > 0)) continue
    if (keep && !keep[key]) continue
    if (!validAlias(alias)) continue
    if (TCP_CODES.indexOf(probe.tcp) < 0 || AUTH_CODES.indexOf(probe.auth) < 0) continue
    lines.push(["R", Math.floor(probe.at), probe.tcp, probe.auth, alias].join("\t"))
  }
  return lines.length > 0 ? lines.join("\n") + "\n" : ""
}

// Anything malformed, from the future, or older than a month is dropped
// rather than shown: a remembered "Authenticated" is only worth showing while
// it is a recent fact.
function parseResults(text, now) {
  var out = {}
  var count = 0
  var lines = String(text === undefined || text === null ? "" : text).split("\n")
  for (var i = 0; i < lines.length && count < RESULT_MAX_COUNT; i++) {
    var fields = lines[i].split("\t")
    if (fields.length !== 5 || fields[0] !== "R") continue
    if (!/^[0-9]{1,12}$/.test(fields[1])) continue
    var at = Number(fields[1])
    if (at > now + 300 || now - at > RESULT_MAX_AGE) continue
    if (TCP_CODES.indexOf(fields[2]) < 0 || AUTH_CODES.indexOf(fields[3]) < 0) continue
    if (fields[2] === "" && fields[3] === "") continue
    if (!validAlias(fields[4])) continue
    out[":" + fields[4]] = { tcp: fields[2], auth: fields[3], message: "", tested: true, at: at, remembered: true }
    count++
  }
  return out
}

// How long ago, in the fewest words. Nothing for the last minute: a result
// that just arrived does not need a timestamp to be believed.
function ageText(at, now) {
  if (!(at > 0) || !(now > 0)) return ""
  var seconds = Math.max(0, now - at)
  if (seconds < 60) return ""
  if (seconds < 3600) return Math.floor(seconds / 60) + " min ago"
  if (seconds < 48 * 3600) return Math.floor(seconds / 3600) + " h ago"
  return Math.floor(seconds / 86400) + " d ago"
}

// The one-word answer in the details header. It is status, so it says what the
// last test found and nothing it did not: an untested host is "Not tested",
// not a guess from the key on disk.
function hostBadge(host, probe) {
  if (host && host.wildcard) return { state: STATE_UNKNOWN, text: "Pattern" }
  var state = hostState(probe)
  if (state === STATE_UNKNOWN) return { state: state, text: "Not tested" }
  if (probe.auth === "ok") return { state: state, text: "Authenticated" }
  if (probe.auth === "denied") return { state: state, text: "Key refused" }
  if (probe.auth === "hostkey") return { state: state, text: "Host key changed" }
  if (probe.tcp === "fail" || probe.auth === "unreachable") return { state: state, text: "Unreachable" }
  if (state === STATE_OK) return { state: state, text: "Reachable" }
  return { state: state, text: "Error" }
}

// ------------------------------------------------------- launch history

// How many launches the store and the widget's own memory keep. Enforced here
// on read, merge and write so the in-memory list and the file stay in sync.
var HISTORY_LIMIT = 50

// The launch-history store: one line per launch, newest first,
//   H <unix-seconds> <alias>
// Alias last, like the remembered results, because it is the field that may
// contain anything. The file is a preference used for sorting, never a launch
// vector: a name that is not in the configuration is ignored, and a poison
// value must cost nothing but the ordering it bought.
function parseHistory(text, now) {
  var raw = trim(text || "")
  if (raw === "") return []

  var entries = []
  var lines = raw.split("\n")
  for (var l = 0; l < lines.length; l++) {
    var fields = lines[l].split("\t")
    if (fields.length !== 3 || fields[0] !== "H") continue
    if (!/^[0-9]{1,12}$/.test(fields[1])) continue
    entries.push({ name: fields[2], ts: Number(fields[1]) })
  }
  return normalizeHistory(entries, now)
}

// Newest first, one entry per alias, dropping malformed, non-positive or
// future timestamps (matching parseResults's 5-minute clock-skew allowance).
function normalizeHistory(entries, now) {
  var limit = (typeof now === "number" && isFinite(now) && now > 0)
    ? Math.floor(now) : Math.floor(Date.now() / 1000)
  var best = {}
  var order = []

  for (var i = 0; i < (entries || []).length; i++) {
    var entry = entries[i]
    if (!entry) continue
    var name = entry.name
    var ts = entry.ts
    if (!validAlias(name)) continue
    if (typeof ts !== "number" || !isFinite(ts)) continue
    ts = Math.floor(ts)
    if (ts <= 0 || ts > limit + 300) continue
    var key = ":" + name
    if (best[key] === undefined) {
      best[key] = { ts: ts, at: i }
      order.push(key)
    } else if (ts > best[key].ts) {
      best[key].ts = ts
    }
  }

  order.sort(function(a, b) {
    if (best[a].ts !== best[b].ts) return best[b].ts - best[a].ts
    return best[a].at - best[b].at
  })

  var out = []
  for (var j = 0; j < order.length && out.length < HISTORY_LIMIT; j++) {
    var key = order[j]
    out.push({ name: key.slice(1), ts: best[key].ts })
  }
  return out
}

function mergeHistory(first, second, now) {
  return normalizeHistory((first || []).concat(second || []), now)
}

// A name → timestamp map for the list to sort by. Keys carry the same `:`
// prefix the rest of the file uses, so an alias called `constructor` cannot
// collide with an Object.prototype member, and key order preserves the
// newest-first tie-break for launches within the same second.
function historyMap(history, now) {
  var map = {}
  var entries = normalizeHistory(history, now)
  for (var i = 0; i < entries.length; i++) map[":" + entries[i].name] = entries[i].ts
  return map
}

function historyAt(map, name) {
  return map ? map[":" + name] : undefined
}

// A launch puts its alias at the front immediately, so the next open of the
// panel is already ordered even before the store write lands.
function recordLaunch(history, name, ts) {
  if (!validAlias(name) || typeof ts !== "number" || !isFinite(ts) || Math.floor(ts) <= 0)
    return normalizeHistory(history)
  var out = [{ name: name, ts: Math.floor(ts) }]
  for (var i = 0; i < (history || []).length; i++) {
    var entry = history[i]
    if (!entry || entry.name === name) continue
    if (!validAlias(entry.name) || typeof entry.ts !== "number" || !isFinite(entry.ts) || Math.floor(entry.ts) <= 0)
      continue
    out.push({ name: entry.name, ts: Math.floor(entry.ts) })
    if (out.length >= HISTORY_LIMIT) break
  }
  return out
}

// Only the aliases in the config right now are kept, so a removed or renamed
// host is not remembered on its behalf — unless the config could not be read,
// in which case an empty list says nothing and pruning by it would wipe the
// whole store.
function serializeHistory(history, aliases, now) {
  var keep = null
  if (aliases) {
    keep = {}
    for (var a = 0; a < aliases.length; a++) keep[":" + aliases[a]] = true
  }
  var entries = normalizeHistory(history, now)
  var lines = []
  for (var i = 0; i < entries.length; i++) {
    if (keep && !keep[":" + entries[i].name]) continue
    lines.push(["H", entries[i].ts, entries[i].name].join("\t"))
  }
  return lines.length > 0 ? lines.join("\n") + "\n" : ""
}

function isUnreachable(probe) {
  return !!probe && probe.tested === true && (probe.tcp === "fail" || probe.auth === "unreachable")
}

// Concrete hosts, newest launch first — a host that was launched yesterday
// sorts above one that was not launched at all, and one launched ten minutes
// ago sorts above both. The ones nobody launched keep the order the config
// declares them in, which is the order ssh reads them. Hosts known to be
// unreachable from their last test sink to the bottom of the concrete hosts
// (keeping their own recency/config order), and wildcard blocks stay last.
function orderHosts(hosts, recency, probes) {
  var rec = recency || {}
  var probeMap = probes || null
  var rank = {}
  var keys = Object.keys(rec)
  for (var r = 0; r < keys.length; r++) rank[keys[r]] = r
  var concrete = []
  var patterns = []
  for (var i = 0; i < (hosts || []).length; i++) {
    if (hosts[i].wildcard) patterns.push({ host: hosts[i], at: i })
    else concrete.push({ host: hosts[i], at: i })
  }
  concrete.sort(function(a, b) {
    var au = probeMap ? isUnreachable(probeMap[":" + a.host.name]) : false
    var bu = probeMap ? isUnreachable(probeMap[":" + b.host.name]) : false
    if (au !== bu) return au ? 1 : -1
    var at = historyAt(rec, a.host.name)
    var bt = historyAt(rec, b.host.name)
    var ah = typeof at === "number"
    var bh = typeof bt === "number"
    if (ah && !bh) return -1
    if (!ah && bh) return 1
    if (ah && bh) {
      if (at !== bt) return bt - at
      var ar = rank[":" + a.host.name]
      var br = rank[":" + b.host.name]
      if (ar !== br) return ar - br
    }
    return a.at - b.at
  })
  var out = []
  for (var j = 0; j < concrete.length; j++) out.push(concrete[j].host)
  for (var k = 0; k < patterns.length; k++) out.push(patterns[k].host)
  return out
}

// Substring matching over the name, the hostname and the user — the three
// things anyone types when they are looking for a host.
// While details are hidden only the alias is searched: matching on an address
// would show, on screen, which host it belongs to.
function filterHosts(hosts, query, namesOnly) {
  var needle = trim(query).toLowerCase()
  var out = []

  for (var i = 0; i < (hosts || []).length; i++) {
    var host = hosts[i]
    if (needle === "") { out.push(host); continue }
    var haystack = (namesOnly
      ? [host.name, host.aliases ? host.aliases.join(" ") : ""]
      : [host.name, host.hostName, host.user, host.aliases ? host.aliases.join(" ") : ""])
      .join(" ").toLowerCase()
    if (haystack.indexOf(needle) >= 0) out.push(host)
  }

  return out
}

function clampIndex(index, count) {
  if (count <= 0) return 0
  var n = Number(index)
  if (!isFinite(n)) return 0
  return Math.max(0, Math.min(count - 1, Math.round(n)))
}

function moveIndex(index, delta, count) {
  if (count <= 0) return 0
  var n = clampIndex(index, count) + delta
  while (n < 0) n += count
  return n % count
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    STATE_OK: STATE_OK,
    STATE_BAD: STATE_BAD,
    STATE_WARN: STATE_WARN,
    STATE_UNKNOWN: STATE_UNKNOWN,
    glyphFor: glyphFor,
    dotFor: dotFor,
    parseIoStatus: parseIoStatus,
    plainLabel: plainLabel,
    pastedText: pastedText,
    parseEffective: parseEffective,
    effectiveValue: effectiveValue,
    effectiveList: effectiveList,
    parseProbe: parseProbe,
    parseAgent: parseAgent,
    agentHasFingerprint: agentHasFingerprint,
    identityAgent: identityAgent,
    identityPlan: identityPlan,
    samePath: samePath,
    normalizePath: normalizePath,
    shortenPath: shortenPath,
    checklist: checklist,
    findings: findings,
    hostSubtitle: hostSubtitle,
    rowProblem: rowProblem,
    hostState: hostState,
    hostBadge: hostBadge,
    serializeResults: serializeResults,
    MASK: MASK,
    MASKED_TARGET: MASKED_TARGET,
    looksLikeAddress: looksLikeAddress,
    displayName: displayName,
    secretsFor: secretsFor,
    maskText: maskText,
    parseResults: parseResults,
    ageText: ageText,
    RESULT_MAX_AGE: RESULT_MAX_AGE,
    HISTORY_LIMIT: HISTORY_LIMIT,
    parseHistory: parseHistory,
    normalizeHistory: normalizeHistory,
    mergeHistory: mergeHistory,
    historyMap: historyMap,
    historyAt: historyAt,
    recordLaunch: recordLaunch,
    serializeHistory: serializeHistory,

    orderHosts: orderHosts,
    filterHosts: filterHosts,
    clampIndex: clampIndex,
    moveIndex: moveIndex
  }
}
