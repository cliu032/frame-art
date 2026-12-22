#!/bin/sh
# Test stand-in for Samsung's tz and sdb tools. It never talks to a TV.
#
# It appends one line per call to the file named by FAKE_TZ_LOG: the tool name, then each
# argument in [brackets]. The tool name is FAKE_TOOL_NAME, or the name it was called by.
#
#   FAKE_TZ_EXIT      exit with this code on every call (default 0)
#   FAKE_TZ_FAIL_ON   instead fail only this call, as "<tool>:<first argument>", e.g. tz:install,
#                     or "<tool>:<fifth argument>" for "sdb -s <tv> shell 0 <what>", e.g.
#                     sdb:vd_appuninstall
#   FAKE_STATE_DIR    folder for the fake TV's state: "connected" (the address sdb connect gave)
#                     and "uninstalled" (the app ids vd_appuninstall removed, one per line); empty
#                     files mean "no"
#
# "sdb -s <tv> shell 0 applist" answers (exit 0) only when <tv> is the connected address, and not
# while FAKE_SDB_STALE or FAKE_SDB_DEAD say otherwise.
#   FAKE_APP_IDS      the app ids installed on the fake TV, separated by spaces. vd_applist prints
#                     each one not yet removed in the TV's measured shape:
#                     --------------app_id                                =<id>-------------
#                     with a made-up separator and title line before it
#   FAKE_APPLIST      more text vd_applist prints first, as it is (made-up header or decoy lines)
#   FAKE_APPLIST_CRLF when 1, the app lines end with a carriage return and a newline
#   FAKE_UNINSTALL_KEEPS     when 1, vd_appuninstall says it worked but removes nothing
#   FAKE_UNINSTALL_FAIL_ID   vd_appuninstall of this one id fails (exit 1)
#   FAKE_SDB_NO_CONNECT  when 1, "sdb connect" does not connect
#   FAKE_SDB_STALE    when 1, the connection has gone stale, as after a TV restart: "sdb devices"
#                     still lists the TV, but "sdb -s <tv> shell 0 applist" says "error: target not
#                     found" (exit 1) until kill-server, start-server and connect have run, in
#                     that order (kept in "server" in FAKE_STATE_DIR)
#   FAKE_SDB_DEAD     when 1, "sdb -s <tv> shell 0 applist" never answers, even after a restart
#   FAKE_TZ_CWD_LOG   when set, also append "<tool> <the folder it was run from>" to this file
#
# vd_appuninstall of an id the fake TV does not list fails (exit 1).
set -eu
set -f

name=${FAKE_TOOL_NAME:-$(basename "$0")}
log=${FAKE_TZ_LOG:?FAKE_TZ_LOG must be set}
state=${FAKE_STATE_DIR:-}

{
  printf '%s' "$name"
  for arg in "$@"; do
    printf ' [%s]' "$arg"
  done
  printf '\n'
} >> "$log"
if [ -n "${FAKE_TZ_CWD_LOG:-}" ]; then
  printf '%s %s\n' "$name" "$(pwd -P)" >> "$FAKE_TZ_CWD_LOG"
fi

first=${1:-}
fifth=${5:-}
if [ -n "${FAKE_TZ_FAIL_ON:-}" ]; then
  if [ "$FAKE_TZ_FAIL_ON" = "$name:$first" ] || { [ -n "$fifth" ] && [ "$FAKE_TZ_FAIL_ON" = "$name:$fifth" ]; }; then
    printf 'fake %s: %s failed\n' "$name" "$first" >&2
    exit "${FAKE_TZ_EXIT:-1}"
  fi
elif [ "${FAKE_TZ_EXIT:-0}" -ne 0 ]; then
  exit "$FAKE_TZ_EXIT"
fi

# Was this app id removed by an earlier vd_appuninstall?
removed() {
  [ -n "$state" ] && [ -f "$state/uninstalled" ] && grep -x -F -q -- "$1" "$state/uninstalled"
}

# Is this app id on the fake TV now?
installed() {
  for have in ${FAKE_APP_IDS:-}; do
    if [ "$have" = "$1" ] && ! removed "$1"; then
      return 0
    fi
  done
  return 1
}

app_line() {
  if [ "${FAKE_APPLIST_CRLF:-0}" = '1' ]; then
    printf '%s\r\n' "$1"
  else
    printf '%s\n' "$1"
  fi
}

# What kill-server, start-server and connect have done so far: "", killed, started or fresh.
server_state() {
  if [ -n "$state" ] && [ -f "$state/server" ]; then
    cat "$state/server"
  fi
}

# Does the fake TV answer at this address?
answers() {
  [ "${FAKE_SDB_DEAD:-0}" = '1' ] && return 1
  [ -n "$state" ] && [ -s "$state/connected" ] && [ "$(cat "$state/connected")" = "$1" ] || return 1
  [ "${FAKE_SDB_STALE:-0}" = '1' ] && [ "$(server_state)" != 'fresh' ] && return 1
  return 0
}

case "$name:$first" in
  tz:pack)
    out=''
    prev=''
    for arg in "$@"; do
      [ "$prev" = '-o' ] && out=$arg
      prev=$arg
    done
    [ -n "$out" ] && printf 'fake signed package\n' > "$out"
    ;;
  sdb:devices)
    printf 'List of devices attached\n'
    if [ -n "$state" ] && [ -s "$state/connected" ]; then
      printf '%s\tdevice\tfake-tv\n' "$(cat "$state/connected")"
    fi
    ;;
  sdb:kill-server)
    [ -n "$state" ] && printf 'killed' > "$state/server"
    ;;
  sdb:start-server)
    [ -n "$state" ] && [ "$(server_state)" = 'killed' ] && printf 'started' > "$state/server"
    ;;
  sdb:connect)
    [ -n "$state" ] && [ "$(server_state)" = 'started' ] && printf 'fresh' > "$state/server"
    if [ "${FAKE_SDB_NO_CONNECT:-0}" = '1' ]; then
      printf 'failed to connect to %s\n' "${2:-}"
    else
      [ -n "$state" ] && printf '%s' "${2:-}" > "$state/connected"
      printf 'connected to %s\n' "${2:-}"
    fi
    ;;
  sdb:-s)
    what=${5:-}
    if [ "$what" = 'applist' ]; then
      if ! answers "${2:-}"; then
        printf 'error: target not found\n' >&2
        printf "error: serial number '%s' wrong\n" "${2:-}" >&2
        exit 1
      fi
      printf 'Made-up installed app list\n'
    elif [ "$what" = 'vd_applist' ]; then
      [ -n "${FAKE_APPLIST:-}" ] && printf '%s\n' "$FAKE_APPLIST"
      for id in ${FAKE_APP_IDS:-}; do
        removed "$id" && continue
        app_line '------------------------------------------------------------'
        app_line "$(printf -- '--------------%-38s=%s-------------' 'app_title' 'Made-up app')"
        app_line "$(printf -- '--------------%-38s=%s-------------' 'app_id' "$id")"
      done
    elif [ "$what" = 'vd_appuninstall' ]; then
      id=${6:-}
      if [ -n "${FAKE_UNINSTALL_FAIL_ID:-}" ] && [ "$id" = "$FAKE_UNINSTALL_FAIL_ID" ]; then
        printf 'fake sdb: could not remove %s\n' "$id" >&2
        exit 1
      fi
      if ! installed "$id"; then
        printf 'fake sdb: no app %s\n' "$id" >&2
        exit 1
      fi
      if [ "${FAKE_UNINSTALL_KEEPS:-0}" != '1' ] && [ -n "$state" ]; then
        printf '%s\n' "$id" >> "$state/uninstalled"
      fi
      printf 'result: ok\n'
    fi
    ;;
esac
exit 0
