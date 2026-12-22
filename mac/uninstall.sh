#!/bin/sh
# Frame Art - remove this app, and only this app, from the TV.
#
#   sh mac/uninstall.sh [--dry-run] [--settings FILE]
#
# It reads the package id from app/config.xml, reads the TV's app list, and removes every app id
# the TV lists whose package part (the text before the first dot) is exactly that package id, one
# at a time with Samsung's sdb tool, printing each id first. Then it reads the list again and
# checks that none is left. An app of any other package is never touched, even one with a similar
# name. When the TV lists none, it says so and removes nothing. The pictures in My Photos stay.
#
# Why every id of the package, not only the application id: the TV lists an app as its package
# id, a dot and the signed file's name without .wgt (measured: a build signed as frame-art.wgt was
# listed as FrameArt01.frame-art). mac/install.sh now names the signed file after the application
# id, so a new install is listed by the application id, and an older one by the old name.
#
# The app's record file is in the TV's shared documents folder and should stay too (this has not
# been tried yet). The list command (vd_applist) has been used with the TV; the remove command
# (vd_appuninstall) has not been tried on a TV yet: run --dry-run first, and on the first real use
# check each step's output.
#
# --dry-run prints every command and runs none of them. It does not read the TV's app list either,
# so it cannot say which ids a real run would remove.
#
# For the tests only: FRAME_ART_APP_DIR (another app folder, honoured only when FRAME_ART_TESTING
# is 1) and FRAME_ART_NODE.
set -eu
# No file name patterns are used here: an id read from the TV must never expand into file names.
set -f

DRY=0
SETTINGS_ARG=''

say() { printf '%s\n' "$*"; }
fail() { printf 'Stopped: %s\n' "$*" >&2; exit 1; }
usage() { say 'Use: sh mac/uninstall.sh [--dry-run] [--settings FILE]'; }

while [ $# -gt 0 ]; do
  case $1 in
    --dry-run) DRY=1 ;;
    --settings)
      [ $# -ge 2 ] || { usage >&2; exit 2; }
      SETTINGS_ARG=$2
      shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; exit 2 ;;
  esac
  shift
done

SCRIPT_DIR=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
REPO_DIR=$(CDPATH='' cd -- "$SCRIPT_DIR/.." && pwd -P)
NODE=${FRAME_ART_NODE:-node}

if [ -z "$SETTINGS_ARG" ]; then
  SETTINGS="$REPO_DIR/mac/local-settings.json"
else
  case $SETTINGS_ARG in
    /*) SETTINGS=$SETTINGS_ARG ;;
    *) SETTINGS="$(pwd -P)/$SETTINGS_ARG" ;;
  esac
fi
cd "$REPO_DIR"
# The app folder (and so the package whose ids are removed) is always app/, except in the tests
# (FRAME_ART_TESTING=1 and FRAME_ART_APP_DIR).
APP_DIR=app
if [ "${FRAME_ART_TESTING:-0}" = 1 ] && [ -n "${FRAME_ART_APP_DIR:-}" ]; then
  APP_DIR=$FRAME_ART_APP_DIR
fi

if [ ! -f "$SETTINGS" ]; then
  say "No settings file at: $SETTINGS" >&2
  say 'Make one from the template, then fill in your own values:' >&2
  say '  cp mac/local-settings.example.json mac/local-settings.json' >&2
  say 'Nothing was run.' >&2
  exit 2
fi
if ! command -v "$NODE" >/dev/null 2>&1; then
  fail 'Node was not found. Install Node 22 or newer first.'
fi

quote() {
  case $1 in
    '') printf "''" ;;
    *[!A-Za-z0-9_./:=@%+,-]*) printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")" ;;
    *) printf '%s' "$1" ;;
  esac
}

show() {
  printf '  $'
  for show_arg in "$@"; do
    printf ' '
    quote "$show_arg"
  done
  printf '\n'
}

# run_cmd HINT CMD...: print the command; in a dry run stop there; otherwise run it, and on a
# failure stop with the exit code and HINT (what to do next, in plain words).
run_cmd() {
  run_hint=$1
  shift
  show "$@"
  [ "$DRY" -eq 1 ] && return 0
  set +e
  "$@"
  run_status=$?
  set -e
  [ "$run_status" -eq 0 ] || fail "this command failed (exit $run_status). $run_hint"
}

# What to do next when a step fails.
HINT_SDB='Check that the TV is on, Developer Mode is on, its Host PC address is this Mac, and both are on the same network.'
HINT_REMOVE="Run sh mac/uninstall.sh again, or remove Frame Art from the TV's Apps screen."
HINT_LIST='Nothing was removed. Check that the TV is on with Developer Mode on, then run sh mac/uninstall.sh again.'
HINT_CHECK="Run sh mac/uninstall.sh again to check, or remove Frame Art from the TV's Apps screen."

setting() {
  "$NODE" mac/settings.js --settings "$SETTINGS" get "$1"
}

if [ "$DRY" -eq 1 ]; then
  say 'Frame Art uninstall - DRY RUN: every command is printed, none is run.'
else
  say 'Frame Art uninstall'
fi
say 'Before this removes the app: if Frame Art is open on the TV, leave it first (Back on its Home screen). Never remove it while it is adding pictures.'

say ''
say 'Step 1 of 4: check the settings'
show "$NODE" mac/settings.js --settings "$SETTINGS" check
set +e
"$NODE" mac/settings.js --settings "$SETTINGS" check
check_status=$?
set -e
[ "$check_status" -eq 0 ] || fail 'the settings need fixing (see above).'

TV_TARGET=$(setting target)
SDB_BIN=$(setting sdb)
set +e
PACKAGE_ID=$("$NODE" mac/build-app.js package-id --app-dir "$APP_DIR")
pkg_status=$?
APP_ID=$("$NODE" mac/build-app.js app-id --app-dir "$APP_DIR")
ids_status=$?
set -e
if [ "$pkg_status" -ne 0 ] || [ "$ids_status" -ne 0 ]; then
  fail 'could not read the package id and the application id from config.xml (see above). Nothing was run on the TV.'
fi
case $PACKAGE_ID in
  ''|*[!A-Za-z0-9]*) fail 'the package id in config.xml must be letters and digits only. Nothing was run on the TV.' ;;
esac
say "  Application id: $APP_ID"
say "  Package id: $PACKAGE_ID"

if [ "$DRY" -eq 0 ]; then
  [ -x "$SDB_BIN" ] || command -v "$SDB_BIN" >/dev/null 2>&1 || fail "Samsung's sdb tool was not found where the settings say."
fi

tv_listed() {
  devices_out=$("$SDB_BIN" devices 2>&1) || return 1
  printf '%s\n' "$devices_out" | awk -v t="$TV_TARGET" '$1 == t && $2 == "device" { found = 1 } END { exit found ? 0 : 1 }'
}

# Does the TV really answer? sdb can keep listing the TV after it was restarted although the
# connection has gone stale (seen on a real TV): the next command then says "error: target not
# found". This read-only command only lists the installed apps; its output is thrown away.
tv_answers() {
  "$SDB_BIN" -s "$TV_TARGET" shell 0 applist </dev/null >/dev/null 2>&1
}

# Is the TV listed, and does it answer? Each command is printed before it runs.
tv_up() {
  show "$SDB_BIN" devices
  tv_listed || return 1
  show "$SDB_BIN" -s "$TV_TARGET" shell 0 applist
  tv_answers
}

# The app ids in the TV's app list, one per line, each once, in list order. The list shows each
# app's id on a line of this shape (measured on the TV):
#   --------------app_id                                =FrameArt01.frame-art-------------
# so an id is what follows "=" on an app_id line, up to a space, without the trailing dashes.
# Every other line is ignored.
listed_ids() {
  printf '%s\n' "$1" | awk '
    { sub(/\r$/, "") }
    /^[- \t]*app_id[ \t]*=/ {
      v = $0
      sub(/^[- \t]*app_id[ \t]*=[ \t]*/, "", v)
      sub(/[ \t].*$/, "", v)
      sub(/-+$/, "", v)
      if (v != "" && !(v in seen)) { seen[v] = 1; print v }
    }'
}

# Of those, the ids whose package part (the text before the first dot) is exactly this app's
# package id: with FrameArt01, FrameArt01.FrameArt and FrameArt01.frame-art are this app;
# FrameArt02.FrameArt and XFrameArt01.FrameArt are not.
own_ids() {
  printf '%s\n' "$1" | awk -v p="$PACKAGE_ID" '{ i = index($0, "."); if (i > 1 && substr($0, 1, i - 1) == p) print }'
}

count_lines() {
  printf '%s\n' "$1" | awk 'NF { n++ } END { print n + 0 }'
}

# Text from the TV made safe to print: anything but letters, digits, dot, dash, underscore and
# space shows as ?.
plain() {
  printf '%s' "$1" | tr '\n' ' ' | sed 's/[^A-Za-z0-9._ -]/?/g; s/ *$//'
}

# read_list: read the TV's app list into LIST_ALL (every listed id) and LIST_OWN (the ids of this
# package). Returns 1 when the list cannot be read, 2 when it holds no app id at all (so it is not
# in the shape above, and saying "not on the TV" would be a guess).
read_list() {
  list_out=$("$SDB_BIN" -s "$TV_TARGET" shell 0 vd_applist 2>&1) || return 1
  LIST_ALL=$(listed_ids "$list_out")
  [ -n "$LIST_ALL" ] || return 2
  LIST_OWN=$(own_ids "$LIST_ALL")
  return 0
}

say ''
say 'Step 2 of 4: make sure the developer connection to the TV is up'
if [ "$DRY" -eq 1 ]; then
  show "$SDB_BIN" devices
  show "$SDB_BIN" -s "$TV_TARGET" shell 0 applist
  say '  When the TV is not listed, or does not answer:'
  show "$SDB_BIN" kill-server
  show "$SDB_BIN" start-server
  show "$SDB_BIN" connect "$TV_TARGET"
  show "$SDB_BIN" devices
  show "$SDB_BIN" -s "$TV_TARGET" shell 0 applist
else
  if tv_up; then
    say '  The TV is connected.'
  else
    say '  The TV is not listed, or its connection has gone stale. Starting the connection again:'
    run_cmd "$HINT_SDB" "$SDB_BIN" kill-server
    run_cmd "$HINT_SDB" "$SDB_BIN" start-server
    run_cmd "$HINT_SDB" "$SDB_BIN" connect "$TV_TARGET"
    tv_up || fail 'the TV is still not connected. Check that Developer Mode is on, that its Host PC address is this Mac, and that both are on the same network.'
    say '  The TV is connected.'
  fi
fi

say ''
say 'Step 3 of 4: find Frame Art on the TV'
show "$SDB_BIN" -s "$TV_TARGET" shell 0 vd_applist
LIST_ALL=''
LIST_OWN=''
if [ "$DRY" -eq 1 ]; then
  say "  A real run reads this list and picks every app id in it whose package part (the text"
  say "  before the first dot) is $PACKAGE_ID, such as $APP_ID."
  say '  No app of another package is picked.'
else
  set +e
  read_list
  read_status=$?
  set -e
  case $read_status in
    0) ;;
    1) fail "could not read the list of apps on the TV. $HINT_LIST" ;;
    *) fail "the TV's app list holds no app id at all, so it could not be read as expected. $HINT_LIST" ;;
  esac
  # Only plain ids go back to the TV: sdb hands its words to the TV's shell.
  for id in $LIST_OWN; do
    case $id in
      *[!A-Za-z0-9._-]*)
        fail "the TV lists an app id of this package with characters this script does not pass to the TV: $(plain "$id"). Nothing was removed. Remove Frame Art from the TV's Apps screen instead." ;;
    esac
  done
  own_count=$(count_lines "$LIST_OWN")
  say "  The TV lists $(count_lines "$LIST_ALL") apps; $own_count of them with the package id $PACKAGE_ID."
  if [ "$own_count" -eq 0 ]; then
    say '  Frame Art is not on the TV. Nothing to remove.'
    exit 0
  fi
  for id in $LIST_OWN; do
    say "    $id"
  done
fi

say ''
say "Step 4 of 4: remove them one at a time (only ids of the package $PACKAGE_ID), then check"
if [ "$DRY" -eq 1 ]; then
  printf '%s <listed id>\n' "$(show "$SDB_BIN" -s "$TV_TARGET" shell 0 vd_appuninstall)"
  say "  (once for each listed app id of the package $PACKAGE_ID, which is printed first; none when"
  say '  the TV lists none)'
  show "$SDB_BIN" -s "$TV_TARGET" shell 0 vd_applist
else
  for id in $LIST_OWN; do
    say "  Removing $id"
    run_cmd "$HINT_REMOVE" "$SDB_BIN" -s "$TV_TARGET" shell 0 vd_appuninstall "$id"
  done
  say '  Checking that none is left:'
  show "$SDB_BIN" -s "$TV_TARGET" shell 0 vd_applist
  set +e
  read_list
  read_status=$?
  set -e
  case $read_status in
    0) ;;
    1) fail "could not read the list of apps on the TV to check the removal. $HINT_CHECK" ;;
    *) fail "the TV's app list holds no app id at all, so the removal could not be checked. $HINT_CHECK" ;;
  esac
  if [ -n "$LIST_OWN" ]; then
    fail "the TV still lists $(plain "$LIST_OWN"). $HINT_CHECK"
  fi
  say "  The TV lists no app id with the package id $PACKAGE_ID."
fi

say ''
if [ "$DRY" -eq 1 ]; then
  say 'Dry run finished. Nothing was run.'
else
  say 'Done. Frame Art is removed from the TV.'
fi
say 'The pictures in My Photos stay. The record file is in the TV'"'"'s shared documents folder and'
say 'should stay too (this has not been tried yet), so a later install would still know which'
say 'pictures were sent.'
