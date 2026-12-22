#!/bin/sh
# Frame Art - build, sign and install the app on the TV with one command.
#
#   sh mac/install.sh [--dry-run] [--settings FILE] [--no-tests] [--run]
#
#   --dry-run        print every command and run none of them (the settings and app/config.xml
#                    are still read, so the printed commands are the real ones)
#   --settings FILE  use this settings file instead of mac/local-settings.json
#   --no-tests       skip the test run
#   --run            start the app on the TV after installing it
#
# Steps: check the settings, run all tests, make the seed, build the copy and its zip, sign it
# with tz pack, make sure the developer connection to the TV is up, install with tz install,
# and with --run start it. Each step is printed; the first failure stops everything.
#
# The signed file is named after the name part of the application id in app/config.xml (for
# FrameArt01.FrameArt it is FrameArt.wgt), because the TV lists the app by its package id and the
# signed file's name. When config.xml has no usable one it stops right after the settings check,
# before the tests, the build and Samsung's tools.
#
# Samsung's tools (tz pack, tz install, tz run, sdb) run from the build output folder, never from
# the repository folder, so nothing they may write next to themselves can land in the repository.
#
# For the tests only: FRAME_ART_APP_DIR (another app folder, honoured only when FRAME_ART_TESTING
# is 1), FRAME_ART_STAMP (a fixed build name) and FRAME_ART_NODE (another node command).
set -eu

DRY=0
NO_TESTS=0
RUN_AFTER=0
SETTINGS_ARG=''

say() { printf '%s\n' "$*"; }
fail() { printf 'Stopped: %s\n' "$*" >&2; exit 1; }

usage() {
  say 'Use: sh mac/install.sh [--dry-run] [--settings FILE] [--no-tests] [--run]'
}

while [ $# -gt 0 ]; do
  case $1 in
    --dry-run) DRY=1 ;;
    --no-tests) NO_TESTS=1 ;;
    --run) RUN_AFTER=1 ;;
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

# The settings file, made absolute before leaving the caller's folder.
if [ -z "$SETTINGS_ARG" ]; then
  SETTINGS="$REPO_DIR/mac/local-settings.json"
else
  case $SETTINGS_ARG in
    /*) SETTINGS=$SETTINGS_ARG ;;
    *) SETTINGS="$(pwd -P)/$SETTINGS_ARG" ;;
  esac
fi
cd "$REPO_DIR"

# The app folder is always app/, except in the tests (FRAME_ART_TESTING=1 and FRAME_ART_APP_DIR).
APP_DIR=app
if [ "${FRAME_ART_TESTING:-0}" = 1 ] && [ -n "${FRAME_ART_APP_DIR:-}" ]; then
  APP_DIR=$FRAME_ART_APP_DIR
fi

if [ ! -f "$SETTINGS" ]; then
  say "No settings file at: $SETTINGS" >&2
  say 'Make one from the template, then fill in your own values:' >&2
  say '  cp mac/local-settings.example.json mac/local-settings.json' >&2
  say 'It is git-ignored and never leaves this Mac. Nothing was run.' >&2
  exit 2
fi

if ! command -v "$NODE" >/dev/null 2>&1; then
  fail 'Node was not found. Install Node 22 or newer first.'
fi

# Print one argument so it can be pasted back into a shell.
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
HINT_SEED='Check the seed paths in mac/local-settings.json, or remove the "seed" part to build without one. Nothing was installed.'
HINT_BUILD='Read the message above. Nothing was installed.'
HINT_PACK='Check that "certificateProfile" names the profile made for this TV and that it has not passed its end date. Nothing was installed.'
HINT_SDB='Check that the TV is on, Developer Mode is on, its Host PC address is this Mac, and both are on the same network.'
HINT_INSTALL='Check that the TV is on with Developer Mode on, then run sh mac/install.sh again. If the message says the certificate does not match, run sh mac/uninstall.sh first (the pictures in My Photos stay).'
HINT_RUN="Frame Art is installed; open it from the TV's Apps screen."

# Read one value from the settings (read-only, also in a dry run).
setting() {
  "$NODE" mac/settings.js --settings "$SETTINGS" get "$1"
}

STEP=0
TOTAL=7
[ "$RUN_AFTER" -eq 1 ] && TOTAL=8
step() {
  STEP=$((STEP + 1))
  say ''
  say "Step $STEP of $TOTAL: $*"
}

if [ "$DRY" -eq 1 ]; then
  say 'Frame Art install - DRY RUN: every command is printed, none is run.'
else
  say 'Frame Art install'
fi
say 'Before this updates the TV: if Frame Art is open on the TV, leave it first (Back on its Home screen). Never update it while it is adding pictures.'

step 'check the settings'
show "$NODE" mac/settings.js --settings "$SETTINGS" check
set +e
"$NODE" mac/settings.js --settings "$SETTINGS" check
check_status=$?
set -e
[ "$check_status" -eq 0 ] || fail 'the settings need fixing (see above).'

TV_TARGET=$(setting target)
TZ_BIN=$(setting tz)
SDB_BIN=$(setting sdb)
PROFILE=$(setting certificateProfile)
BUILD_DIR=$(setting buildDir)
HAS_SEED=$(setting seed)
SEED_FILE=$(setting seed.seedFile)

# The signed file is named after the name part of the application id in config.xml
# (FrameArt01.FrameArt gives FrameArt.wgt). The TV lists an installed app as its package id, a dot
# and the signed file's name without .wgt (measured), so this way it lists the app by its
# application id.
NO_APP_ID='config.xml has no usable application id, so the signed file cannot be named. Put a line like <tizen:application id="PackageId1.AppName" package="PackageId1" .../> in app/config.xml (see the message above). Nothing was installed.'
set +e
SIGNED_NAME=$("$NODE" mac/build-app.js signed-name --app-dir "$APP_DIR")
name_status=$?
set -e
[ "$name_status" -eq 0 ] || fail "$NO_APP_ID"
case $SIGNED_NAME in
  *.wgt) ;;
  *) fail "$NO_APP_ID" ;;
esac
case ${SIGNED_NAME%.wgt} in
  ''|*[!A-Za-z0-9]*) fail "$NO_APP_ID" ;;
esac

set +e
PACKAGE_ID=$("$NODE" mac/build-app.js package-id --app-dir "$APP_DIR")
ids_status=$?
set -e
[ "$ids_status" -eq 0 ] || fail 'could not read the package id from config.xml.'

STAMP=${FRAME_ART_STAMP:-$(date +%Y%m%d-%H%M%S)}
OUT_DIR="$BUILD_DIR/frame-art-$STAMP"
UNSIGNED="$OUT_DIR/frame-art-unsigned.wgt"
SIGNED="$OUT_DIR/$SIGNED_NAME"

tool_found() {
  [ -x "$1" ] || command -v "$1" >/dev/null 2>&1
}
if [ "$DRY" -eq 0 ]; then
  tool_found "$TZ_BIN" || fail "Samsung's tz tool was not found where the settings say."
  tool_found "$SDB_BIN" || fail "Samsung's sdb tool was not found where the settings say."
else
  # a dry run still says so, without stopping
  tool_found "$TZ_BIN" || say "  Note: Samsung's tz tool was not found where the settings say. A real run would stop here."
  tool_found "$SDB_BIN" || say "  Note: Samsung's sdb tool was not found where the settings say. A real run would stop here."
fi

step 'run all tests'
if [ "$NO_TESTS" -eq 1 ]; then
  say '  Skipped (--no-tests).'
else
  # Printed with the pattern itself; the shell expands it only when it runs.
  printf '  $ '
  quote "$NODE"
  printf ' --test test/*.test.js\n'
  if [ "$DRY" -eq 0 ]; then
    set +e
    "$NODE" --test test/*.test.js
    test_status=$?
    set -e
    [ "$test_status" -eq 0 ] || fail 'a test failed, so nothing was built.'
  fi
fi

step 'make the seed of pictures already on the TV'
if [ "$HAS_SEED" = 'yes' ]; then
  run_cmd "$HINT_SEED" "$NODE" mac/make-seed.js --settings "$SETTINGS"
else
  say '  No seed in the settings: the build holds an empty seed.'
fi

step 'build the app copy and its zip (outside the repository)'
if [ "$HAS_SEED" = 'yes' ]; then
  run_cmd "$HINT_BUILD" "$NODE" mac/build-app.js build --app-dir "$APP_DIR" --build-dir "$BUILD_DIR" --stamp "$STAMP" --seed "$SEED_FILE"
else
  run_cmd "$HINT_BUILD" "$NODE" mac/build-app.js build --app-dir "$APP_DIR" --build-dir "$BUILD_DIR" --stamp "$STAMP"
fi
if [ "$DRY" -eq 0 ] && [ ! -f "$UNSIGNED" ]; then
  fail "the build did not make its zip. $HINT_BUILD"
fi

# From here on only Samsung's tools run, with full paths, from the build output folder (outside
# the repository), never from the repository folder.
if [ "$DRY" -eq 1 ]; then
  say "  Samsung's tools will run from the build output folder: $OUT_DIR"
else
  cd "$OUT_DIR" || fail "could not open the build output folder. $HINT_BUILD"
fi

step 'sign it with the certificate profile'
say "  The signed file is named after the application id in config.xml: $SIGNED_NAME"
run_cmd "$HINT_PACK" "$TZ_BIN" pack -t wgt -s "$PROFILE" -b "$UNSIGNED" -o "$SIGNED"
if [ "$DRY" -eq 0 ] && [ ! -f "$SIGNED" ]; then
  fail "tz pack did not make the signed file. $HINT_PACK"
fi

# Is the TV in the developer device list?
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

step 'make sure the developer connection to the TV is up'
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
    if tv_up; then
      say '  The TV is connected.'
    else
      fail 'the TV is still not connected. Check that Developer Mode is on, that its Host PC address is this Mac, and that both are on the same network.'
    fi
  fi
fi

step 'install it on the TV (this replaces the old copy; the record of sent pictures stays)'
run_cmd "$HINT_INSTALL" "$TZ_BIN" install -e "$TV_TARGET" -p "$SIGNED"

if [ "$RUN_AFTER" -eq 1 ]; then
  step 'start the app on the TV'
  run_cmd "$HINT_RUN" "$TZ_BIN" run -e "$TV_TARGET" -p "$PACKAGE_ID"
fi

say ''
if [ "$DRY" -eq 1 ]; then
  say 'Dry run finished. Nothing was run.'
else
  say 'Done. Frame Art is installed on the TV.'
  say "The signed build stays outside the repository, in: $OUT_DIR"
fi
