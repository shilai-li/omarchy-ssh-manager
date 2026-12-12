#!/usr/bin/env bash
#
# The launch-history store: which aliases were launched, newest first, kept so
# the host list can put the last thing you went to at the top.
#
#   history.sh list <path>   the file's bytes on stdout, a status on stderr
#   history.sh write <path>  merge the file with what arrives on stdin
#
# The store is one line per launch, tab-separated:
#   H <unix-seconds> <alias>
# Alias last, like the remembered results, because it is the field that may
# contain anything. Newest first, one entry per alias, at most
# SSHM_MAX_HISTORY lines. The whole file is a preference used for sorting:
# parseHistory re-validates every field on the way back in, and a name that is
# not in the configuration is never connected to.
#
# A write is a transaction: the directory is checked and created 0700 one
# level at a time, the old and new entries are merged under one lock, and the
# result is staged at 0600 in the same directory and renamed into place. A
# reader sees the old file or the new one, never a half-written one, and never
# one readable by anyone else.
#
# A write arrives length-prefixed on stdin, for the same reason
# config-write.sh takes it that way: the caller holds the pipe open for the
# life of the session, so end-of-file never comes.

set -u
. "${BASH_SOURCE[0]%/*}/guard.sh"

mode=${1:-}
path=${2:-}
staging=""
incoming=""

cleanup() {
  [ -n "$staging" ] && rm -f -- "$staging"
  [ -n "$incoming" ] && rm -f -- "$incoming"
}
trap cleanup EXIT

# Reads report on stderr, writes on stdout; the rest is the same.
out=1
[ "$mode" = "list" ] && out=2
emit() { printf '%s\t%s\n' "$1" "$2" >&"$out"; }

reject() {
  emit S rejected
  emit R "$1"
  exit 0
}

case $mode in
  list | write) ;;
  *) reject "usage: history.sh list|write <path>" ;;
esac
[ -n "$path" ] || reject "usage: history.sh $mode <path>"

dir=${path%/*}
[ -n "$dir" ] || dir=/

# ---- Reading. Nothing remembered is an ordinary state, as is a directory
#      that was never created.
if [ "$mode" = "list" ]; then
  sshm_check_dir "$dir"
  case $? in
    1) reject "$sshm_reason" ;;
    2) emit S missing; exit 0 ;;
  esac
  sshm_check_file "$path" "$SSHM_MAX_HISTORY_BYTES"
  case $? in
    0) ;;
    2) emit S missing; exit 0 ;;
    *) reject "$sshm_reason" ;;
  esac
  sshm_run_bounded "$SSHM_TOOL_SECONDS" head -c "$SSHM_MAX_HISTORY_BYTES" -- "$path" || reject "could not read $path"
  emit S ok
  exit 0
fi

# ---- Writing. The directory first: ours, nobody else's to write, created
#      one level if it is not there and never with `mkdir -p`.
sshm_check_dir "$dir"
case $? in
  1) reject "$sshm_reason" ;;
  2)
    parent=${dir%/*}
    [ -n "$parent" ] || parent=/
    sshm_check_dir "$parent" || reject "$sshm_reason"
    mkdir -m 700 -- "$dir" 2>/dev/null || reject "could not create $dir"
    sshm_check_dir "$dir" || reject "$sshm_reason"
    ;;
esac

IFS= read -r want || reject "no content on stdin"
case $want in
  "" | *[!0-9]*) reject "malformed length prefix" ;;
esac
[ "$want" -le "$SSHM_MAX_HISTORY_BYTES" ] || reject "refusing to write more than $SSHM_MAX_HISTORY_BYTES bytes"

incoming=$(mktemp -- "$dir/.history-incoming.XXXXXXXX") || reject "could not create a staging file in $dir"
chmod 600 -- "$incoming" || reject "could not set the mode of the staging file"

timeout "$SSHM_TOOL_SECONDS" head -c "$want" >"$incoming" || reject "the new contents did not arrive"
got=$(stat -c '%s' -- "$incoming")
[ "$got" = "$want" ] || reject "expected $want bytes, got $got"

# One writer at a time, scoped to the lock file the other scripts use. Taken
# only around the merge: a caller holding its end of the pipe open must not
# keep the next widget out while it is still writing.
if [ -n "${XDG_RUNTIME_DIR:-}" ] && command -v flock >/dev/null 2>&1 && sshm_check_dir "$XDG_RUNTIME_DIR"; then
  exec 9>"$XDG_RUNTIME_DIR/ssh-manager.lock" 2>/dev/null || true
  flock -w 5 9 2>/dev/null || true
fi

# Whatever sits at the name now has to be something this would have read; a
# directory or a FIFO planted there is refused rather than renamed over.
existing=""
sshm_check_file "$path" "$SSHM_MAX_HISTORY_BYTES"
case $? in
  0) existing=$(sshm_run_bounded "$SSHM_TOOL_SECONDS" head -c "$SSHM_MAX_HISTORY_BYTES" -- "$path") || reject "could not read $path" ;;
  2) ;;
  *) reject "$sshm_reason" ;;
esac

staging=$(mktemp -- "$dir/.history.XXXXXXXX") || reject "could not create a staging file in $dir"
chmod 600 -- "$staging" || reject "could not set the mode of the staging file"

# Merge the old and the new under one lock. `sort` puts the newest launch
# first, `awk` keeps the first line for each alias, and the ceiling is applied
# last so a year of launches cannot grow the file without bound. The alias
# field is last, so a name is never split on a tab or a colon.
tab=$'\t'
{
  printf '%s\n' "$existing"
  cat -- "$incoming"
} | awk -F'\t' '
  NF == 3 && $1 == "H" && $2 ~ /^[0-9]{1,12}$/ &&
  $3 != "" && length($3) <= 256 && $3 !~ /[[:space:][:cntrl:]]/ { print }
' | sort -s -t "$tab" -k2,2nr \
  | awk -F'\t' '!seen[$3]++' \
  | head -n "$SSHM_MAX_HISTORY" >"$staging" || reject "could not merge the store"

# rename(2) replaces the entry itself, so a symlink that appeared at $path
# since the check above is overwritten rather than followed.
sshm_check_file "$path" "$SSHM_MAX_HISTORY_BYTES"
case $? in
  0 | 2) ;;
  *) reject "$sshm_reason" ;;
esac

mv -f -- "$staging" "$path" || reject "could not replace $path"
staging=""

emit S ok
exit 0
