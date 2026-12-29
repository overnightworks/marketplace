#!/usr/bin/env bash
# Run a probe stack's drive once the machine has room, capped and tied to this process.
#
# usage: probe-run [-w WAIT] [-k K CAP] [-p PORT]... [--] COMMAND [ARGUMENT...]
#        probe-run [-w WAIT] --wait-only
#        probe-run -h | --help
#
# Waits (up to WAIT seconds, default and at most 3600) until the 1-minute load average is
# below 1.5 x cores and the run's turn has come, then runs timeout -k K CAP COMMAND... as its child,
# inside a network and pid namespace of its own, and waits for it. The command sees its own pid space and /proc,
# so a process id it prints or writes names nothing outside; stop it through probe-run, never
# by an id it reported.
# --wait-only takes no command: it runs the same wait alone and exits 0 once the machine has room.
# Turns: waiting runs are released one at a time, machine-wide, at least 30 seconds apart, so that
# the load of one shows before the next starts. Under a lock in the gate, /run/user/<uid>/probe-run/,
# held only for this check, a run takes its turn when the last release (the modification time of the
# stamp file there) is at least 30 seconds away from now in either direction and the load, read
# again, is still below the limit. There is no arrival order.
# -w WAIT (1 to 3600) shortens the wait, so a caller that runs probe-run under a cap of its own
# gets exit 75 with the reason before that cap ends it with 124; it never lengthens the wait.
# K is the seconds a stack gets to tear down after TERM (default 30), CAP the seconds
# it may run (default 1800); CAP + K stays within 1830.
# -p PORT (repeatable, 1 to 65535) forwards TCP connections to 127.0.0.1:PORT on the host to
# 127.0.0.1:PORT in the command's namespace, where they arrive from 127.0.0.1: a server the
# command binds there is reached by a client on the host, as the operator's browser. PORT is chosen
# before the start, so a caller that picks a free port gives probe-run that one. probe-run forwards
# no other inbound TCP or UDP port and binds nothing on the host beyond 127.0.0.1, so a server that
# listens on every address in the namespace is not reached from the local network or from the
# host's own address.
# A memory cap, a systemd-run --user --scope unit, wraps probe-run and never runs inside it: the
# drive's own user and network namespace cannot reach the systemd user bus.
#
# While it waits it watches the process that started it and ends without starting the
# command once that process is gone. It then executes itself under setpriv --pdeathsig TERM,
# which keeps its pid and its parent, and checks that the starter is still the parent, since a
# starter gone before the signal was armed is never signalled. From the start on, the end of
# the starter reaches it as a TERM, which stops the stack like any other stop. The command's
# relay to the namespace is armed the same way, so the stack also ends if probe-run is killed.
#
# The namespace comes from pasta (package passt), IPv4 only: the host's listening TCP ports are
# reachable on 127.0.0.1 and localhost in it, outbound traffic and DNS work, and the bridge and veth
# changes other sessions' containers cause never reach it, so Chromium reports no
# net::ERR_NETWORK_CHANGED. The command keeps the starter's uid and gid there, through a user
# namespace nested in pasta's. A host listener on ::1 alone and a container that calls back to a
# server in the namespace are not reached, nor is a server in the namespace that no -p names. IPv6
# stays off because pasta would accept a client that tries ::1 first (curl, Playwright) and reset it
# when the host listens on IPv4 only; with IPv4 only the client is refused at once and falls back to
# 127.0.0.1. timeout runs inside the namespace. pasta ends at once on TERM, leaves its child running
# and clears the death signal on its exec, so a relay between the supervisor and pasta keeps the
# death signal and has the namespace's first process pass one TERM to timeout, which keeps the
# teardown within K.
# A race in pasta's SIGCHLD handler can reap the command without its status, and pasta then never
# exits. So the status travels past pasta: the namespace's first process runs the command, writes
# its status into a FIFO the relay created and reads, which it holds open from the start, and exits
# with it. A pasta that still runs 2 seconds after the status arrives gets a TERM. A pasta that
# ends without a status releases the reader, and the relay reports pasta's own status and says so
# on stderr.
# Gaps: a pasta that hangs before it starts the command is not capped, a relay that is KILLed
# leaves its empty temporary directory, and a drive that ends waits up to 2 seconds for pasta.
#
# The command gets probe-run's stdin and the default INT and QUIT handling.
#
# SIGINT during the wait ends the script at once, without starting the command. After the
# start, SIGINT, SIGHUP and SIGTERM to probe-run (to its pid or, as Ctrl-C, to its process
# group) reach the command as one TERM through timeout, so its teardown runs and KILL follows
# only after K. timeout itself would KILL the command at once on a received INT or HUP.
#
# Exit status: 0 with --wait-only once the machine has room, 2 bad arguments (a PORT included), an
# unreadable load or a gate that cannot be used (a missing flock included), 75 no room within the
# wait, either the load or the turn, as the reason says (no command was started), 4 the starting
# process died before the command started, 69 pasta, pgrep or an unshare with --map-user is missing
# (no command was started), 130 interrupted during the wait (no command
# was started). After the start the status is the command's, except 130 after a SIGINT, 129 after a
# SIGHUP and 143 after a SIGTERM to probe-run, so 124 always means the cap expired.
#
# The tests inject PROBE_RUN_LOADAVG_FILE (the load source, default /proc/loadavg),
# PROBE_RUN_GATE_DIRECTORY (the directory of the turn, default /run/user/<uid>/probe-run) and
# PROBE_RUN_POLL_SECONDS (default 5). The poll and the wait (-w, default 3600) are positive integers
# of at most 4 digits, the wait at most 3600.

set -euo pipefail

readonly LOAD_HALVES_PER_CORE=3
readonly SETTLE_SECONDS=30
readonly TURN_NOT_COME=10
readonly LOAD_ROSE=11
readonly MAXIMUM_TOTAL_SECONDS=1830
readonly MAXIMUM_PORT=65535
readonly EXIT_BAD_INPUT=2
readonly EXIT_NO_ROOM=75
readonly MAXIMUM_WAIT_SECONDS=3600
readonly EXIT_PARENT_GONE=4
readonly EXIT_INTERRUPTED=130
readonly EXIT_HANGUP=129
readonly EXIT_TERMINATED=143
readonly PASTA_GRACE_SECONDS=2
kill_after=30
cap=1800
forwarded_ports=""
readonly SUPERVISE_MARKER=--supervise
readonly RELAY_MARKER=--relay
readonly EXIT_NO_NAMESPACE_TOOL=69
starter=$PPID
starter_ended_message="the process that started probe-run ended during the wait"
guard_refused_message="probe-run or the process that started it ended before the command started; no probe stack was started"

fail() {
  echo "probe-run: $1" >&2
  exit "${2:-$EXIT_BAD_INPUT}"
}

print_usage() {
  sed -n '2,/^$/p' "${BASH_SOURCE[0]}" | sed -e 's/^# \{0,1\}//'
}

# Four digits keep every duration far below the Bash integer limit before they are added.
is_positive_integer() {
  local candidate=$1
  [[ $candidate =~ ^[1-9][0-9]{0,3}$ ]]
}

is_port() {
  local candidate=$1
  [[ $candidate =~ ^[1-9][0-9]{0,4}$ ]] && ((candidate <= MAXIMUM_PORT))
}

# The signal survives the exec into the guard and on into the supervisor or timeout. A process
# that ended since the last check is never signalled, and one whose own parent ended has been
# given a new parent, which the guard sees.
readonly PARENT_GUARD='[[ $PPID == "$1" ]] || { echo "probe-run: $3" >&2; exit "$2"; }; shift 3; exec "$@"'

# The supervisor is probe-run itself after the wait: it keeps the pid and the parent. Bash runs
# a trap only between commands, so the command's timeout runs in the background and is waited
# on. Its status is reported as 130 or 129 once probe-run was interrupted or hung up.
child=""
relay_through_pasta=""
status_directory=""
status_fifo=""
status_reader=""
requested_status=""
stop_requested=""
term_sent=""
first_finished=""
# The namespace's first process once it has started the command, which proves its TERM trap is
# set.
started_namespace_init() {
  local namespace_init
  namespace_init=$(pgrep -P "$child") && pgrep -P "$namespace_init" >/dev/null && echo "$namespace_init"
}
# A signal to the process group ends a sleep at any point. That must not end the shell under set -e,
# and the sleep's stderr is dropped to keep Bash's report of the killed job off probe-run's.
sleep_a_stop_may_end() {
  local seconds=$1
  { sleep "$seconds"; } 2>/dev/null || true
}
# A stop is translated into one TERM: timeout forwards each TERM it gets, so every further one
# would reach the command as another.
send_term_once() {
  [[ -n $child && -z $term_sent ]] || return 0
  term_sent=1
  local target=$child
  # pasta would end at once on TERM, and the namespace's first process, as the init of its pid
  # namespace, drops a TERM it has no handler for, so the TERM waits until that process has started
  # the command and goes to it; once pasta or the status reader has ended there is nothing left to
  # wait for.
  if [[ -n $relay_through_pasta ]]; then
    until target=$(started_namespace_init); do
      kill -0 "$child" 2>/dev/null && kill -0 "$status_reader" 2>/dev/null || return 0
      sleep_a_stop_may_end 0.01
    done
  fi
  kill -TERM "$target" 2>/dev/null || true
}
stop_stack() {
  [[ -z ${1:-} ]] || requested_status=$1
  stop_requested=1
  send_term_once
}

# Both run in the background as the supervisor's child, so each ends in an exec. An async list in
# a script gets /dev/null as stdin and ignored INT and QUIT, so the command gets probe-run's stdin
# back and the default dispositions. pasta ignores INT and HUP, which a signal to the process
# group would otherwise end it with; the command inside the namespace gets them back.
launch_relay() {
  exec setpriv --pdeathsig TERM env --default-signal=INT,QUIT bash -c "$PARENT_GUARD" probe-run \
    "$$" "$EXIT_PARENT_GONE" "$guard_refused_message" "${BASH_SOURCE[0]}" "$RELAY_MARKER" "$forwarded_ports" "$@"
}
# pasta maps the starter to uid 0; a nested user namespace gives the command the starter's uid and
# gid again. unshare does not fork without --fork, so pasta's child stays the one timeout process.
# The first process forwards a TERM, whether it comes from the relay or, as a TERM to probe-run's
# process group, straight from the group (which ends pasta at once), as one TERM to timeout.
readonly IN_NAMESPACE_START='fifo=$1 uid=$2 gid=$3; shift 3
forward_term() { [[ -z ${command_process:-} || -n ${term_forwarded:-} ]] || { term_forwarded=1; kill -TERM "$command_process"; }; }
trap "term_requested=1; forward_term" TERM
exec 3>"$fifo"
: >"$fifo.started"
env --default-signal=INT,HUP,QUIT unshare --user --map-user="$uid" --map-group="$gid" timeout -k "$@" <&0 3>&- &
command_process=$!
[[ -z ${term_requested:-} ]] || forward_term
while status=0; wait "$command_process" || status=$?; kill -0 "$command_process" 2>/dev/null; do :; done
echo "$status" >&3
exit "$status"'
# pasta forwards inbound by default every port the namespace binds, from every address of the host,
# and UDP ports follow the TCP ports named. So both lists are named: no port, or the ports given
# on the host's loopback address, which --host-lo-to-ns-lo delivers to the namespace's own loopback
# address. The outbound lists stay at their default.
launch_in_namespace() {
  local inbound=(-t none -u none)
  [[ -z $forwarded_ports ]] || inbound=(--host-lo-to-ns-lo -t "127.0.0.1/$forwarded_ports" -u none)
  exec env --default-signal=QUIT --ignore-signal=INT,HUP \
    pasta --ipv4-only --config-net "${inbound[@]}" -- /bin/bash -c "$IN_NAMESPACE_START" probe-run \
    "$status_fifo" "$(id -u)" "$(id -g)" "$@"
}

# The reader runs in the background as the relay's child and ends with the status written, when the
# namespace's first process dies (it holds the write end), or once the relay opens the FIFO itself.
# It ignores HUP and TERM, which a signal to the process group would otherwise end it before the
# status came.
start_status_reader() {
  status_directory=$(mktemp -d)
  trap 'rm -rf "$status_directory"' EXIT
  status_fifo=$status_directory/status
  mkfifo "$status_fifo"
  {
    trap '' HUP TERM
    ! read -r received <"$status_fifo" || echo "$received" >"$status_directory/received"
  } &
  status_reader=$!
}

# Returns once one of the children has ended, its pid in first_finished. It tests each child and
# sleeps between the tests: Bash can miss a child's end around a trap and then block on the other
# child, and in its POSIX mode wait -n discards the status it saw. A caller collects a status once
# no child can block it.
wait_for_first_of() {
  while true; do
    for first_finished in "$@"; do
      kill -0 "$first_finished" 2>/dev/null || return 0
    done
    sleep_a_stop_may_end 0.1
  done
}

# Prints the command's status once it came through the FIFO, else pasta's own, and says so.
command_status() {
  if [[ -s $status_directory/received ]]; then
    cat "$status_directory/received"
  else
    echo "probe-run: pasta ended without the command's status" >&2
    echo "$1"
  fi
}

# Reports the command's status once it came through the FIFO, else pasta's own.
await_command_status() {
  wait_for_first_of "$child" "$status_reader"
  local pasta_status
  if [[ $first_finished == "$child" ]]; then
    # Once the first process has started it holds the FIFO open for writing, so its death ends the
    # reader; before that nothing holds it and the relay opens it itself.
    [[ -e $status_fifo.started ]] || : <>"$status_fifo"
    wait_for_first_of "$status_reader"
    wait "$status_reader"
    wait "$child" && pasta_status=0 || pasta_status=$?
    exit "${requested_status:-$(command_status "$pasta_status")}"
  fi
  sleep "$PASTA_GRACE_SECONDS" &
  local grace=$!
  wait_for_first_of "$child" "$grace"
  if [[ $first_finished == "$grace" ]]; then
    kill -TERM "$child" 2>/dev/null || true
  else
    kill "$grace" 2>/dev/null || true
  fi
  wait "$child" && pasta_status=0 || pasta_status=$?
  exit "${requested_status:-$(command_status "$pasta_status")}"
}

supervise() {
  trap 'stop_stack "$EXIT_INTERRUPTED"' INT
  trap 'stop_stack "$EXIT_HANGUP"' HUP
  trap 'stop_stack "$EXIT_TERMINATED"' TERM
  [[ -z $relay_through_pasta ]] || start_status_reader
  "$launch" "$@" <&0 &
  child=$!
  [[ -z $stop_requested ]] || send_term_once
  [[ -z $relay_through_pasta ]] || await_command_status
  wait_for_first_of "$child"
  local child_status
  wait "$child" && child_status=0 || child_status=$?
  exit "${requested_status:-$child_status}"
}

# The first argument marks the supervisor that probe-run executes itself as once the wait is over,
# or the relay it starts under it.
if [[ ${1:-} == "$SUPERVISE_MARKER" ]]; then
  forwarded_ports=$2
  shift 2
  launch=launch_relay
  supervise "$@"
fi
if [[ ${1:-} == "$RELAY_MARKER" ]]; then
  forwarded_ports=$2
  shift 2
  launch=launch_in_namespace
  relay_through_pasta=1
  supervise "$@"
fi
if [[ ${1:-} == -h || ${1:-} == --help ]]; then
  print_usage
  exit 0
fi
readonly WAIT_ONLY_FLAG=--wait-only
wait_only=""
no_stack_note="; no probe stack was started"
wait_seconds=$MAXIMUM_WAIT_SECONDS
stack_option_given=""
while (($#)); do
  case $1 in
    -w)
      [[ $# -ge 2 ]] || fail "-w needs WAIT"
      wait_seconds=$2
      shift 2
      ;;
    "$WAIT_ONLY_FLAG")
      wait_only=1
      no_stack_note=""
      shift
      ;;
    -k)
      [[ $# -ge 3 ]] || fail "-k needs K and CAP"
      stack_option_given=1
      kill_after=$2
      cap=$3
      shift 3
      ;;
    -p)
      [[ $# -ge 2 ]] || fail "-p needs PORT"
      stack_option_given=1
      is_port "$2" || fail "PORT must be a number from 1 to $MAXIMUM_PORT, got '$2'"
      # pasta refuses a port listed twice.
      [[ ,$forwarded_ports, == *,"$2",* ]] || forwarded_ports=${forwarded_ports:+$forwarded_ports,}$2
      shift 2
      ;;
    *) break ;;
  esac
done
[[ -z $wait_only || ( $# -eq 0 && -z $stack_option_given ) ]] || fail "$WAIT_ONLY_FLAG takes no command and no other argument but -w"
if [[ -z $wait_only ]]; then
  [[ ${1:-} != -- ]] || shift
  [[ $# -ge 1 ]] || fail "no command given; usage: probe-run [-w WAIT] [-k K CAP] [-p PORT]... [--] COMMAND [ARGUMENT...] | [-w WAIT] --wait-only"
  is_positive_integer "$kill_after" || fail "K must be a positive integer of at most 4 digits, got '$kill_after'"
  is_positive_integer "$cap" || fail "CAP must be a positive integer of at most 4 digits, got '$cap'"
  ((cap + kill_after <= MAXIMUM_TOTAL_SECONDS)) ||
    fail "CAP + K must be at most $MAXIMUM_TOTAL_SECONDS, got $((cap + kill_after))"
  command -v pasta >/dev/null ||
    fail "pasta is missing (package passt), which gives the command its own network; no probe stack was started" "$EXIT_NO_NAMESPACE_TOOL"
  command -v pgrep >/dev/null ||
    fail "pgrep is missing (package procps), which finds the command inside its network; no probe stack was started" "$EXIT_NO_NAMESPACE_TOOL"
  unshare_help=$(unshare --help 2>&1) || unshare_help=""
  [[ $unshare_help == *--map-user* ]] ||
    fail "unshare with --map-user is missing (package util-linux 2.38 or newer), which keeps the command's uid; no probe stack was started" "$EXIT_NO_NAMESPACE_TOOL"
fi

loadavg_file=${PROBE_RUN_LOADAVG_FILE:-/proc/loadavg}
poll_seconds=${PROBE_RUN_POLL_SECONDS-5}
is_positive_integer "$poll_seconds" || fail "PROBE_RUN_POLL_SECONDS must be a positive integer of at most 4 digits, got '$poll_seconds'"
is_positive_integer "$wait_seconds" && ((wait_seconds <= MAXIMUM_WAIT_SECONDS)) ||
  fail "-w must be a positive integer of at most $MAXIMUM_WAIT_SECONDS, got '$wait_seconds'"
cores=$(nproc)

limit_text="$((LOAD_HALVES_PER_CORE / 2)).$((LOAD_HALVES_PER_CORE % 2 * 5))"
limit_whole=$((cores * LOAD_HALVES_PER_CORE / 2))
limit_has_half=$((cores * LOAD_HALVES_PER_CORE % 2))

# Pure Bash: the limit is a whole number or a whole number and a half, so compare the whole
# parts, and on a tie the first fraction digit against the half.
load_is_below_limit() {
  local load
  read -r load _ <"$loadavg_file" || fail "cannot read a load average from $loadavg_file"
  [[ $load =~ ^([0-9]{1,9})(\.([0-9]+))?$ ]] || fail "no valid 1-minute load in $loadavg_file, got '$load'"
  local whole=$((10#${BASH_REMATCH[1]})) fraction=${BASH_REMATCH[3]:-0}
  ((whole < limit_whole)) && return 0
  ((whole > limit_whole || !limit_has_half)) && return 1
  ((${fraction:0:1} < 5))
}

# The path comes from the uid and never from XDG_RUNTIME_DIR: a caller with a private one would
# get a gate of its own.
gate_directory() {
  echo "${PROBE_RUN_GATE_DIRECTORY-/run/user/$UID/probe-run}"
}

# The subshell holds the lock only for the check and the stamp, so neither the waiting sleep nor
# the command inherits it. Status: 0 released, TURN_NOT_COME, LOAD_ROSE, anything else failed.
take_turn() (
  gate=$1
  stamp=$gate/stamp
  mkdir -p "$gate" || exit
  exec 9>"$gate/lock" || exit
  flock --nonblock --conflict-exit-code "$TURN_NOT_COME" 9 || exit
  if [[ -e $stamp ]]; then
    released=$(stat -c %Y "$stamp") || exit
    since_release=$((EPOCHSECONDS - released))
    ((${since_release#-} >= SETTLE_SECONDS)) || exit "$TURN_NOT_COME"
  fi
  load_is_below_limit || exit "$LOAD_ROSE"
  touch "$stamp" || exit
)

# setpriv --pdeathsig applies only from the exec, so the wait watches the starter itself. A
# starter that ended has left probe-run a new parent, which also holds against pid reuse.
starter_has_ended() {
  local key value
  while read -r key value; do
    [[ $key != PPid: ]] || { [[ $value != "$starter" ]]; return; }
  done <"/proc/$$/status"
}

# Bash runs a trap only between commands, so the wait sleeps in the background and waits on it.
sleeper=""
end_wait_on_interrupt() {
  [[ -z $sleeper ]] || kill "$sleeper" 2>/dev/null || true
  echo "probe-run: interrupted during the wait$no_stack_note" >&2
  exit "$EXIT_INTERRUPTED"
}
trap end_wait_on_interrupt INT

gate=$(gate_directory)
load_held="the 1-minute load was still at or above $limit_text x $cores cores"
turn_held="the turn did not come: another run was released within ${SETTLE_SECONDS}s or was taking its turn"
waited=0
while true; do
  ! starter_has_ended || fail "$starter_ended_message$no_stack_note" "$EXIT_PARENT_GONE"
  held_by=$load_held
  if load_is_below_limit; then
    turn_status=0
    take_turn "$gate" || turn_status=$?
    case $turn_status in
      0) break ;;
      "$TURN_NOT_COME") held_by=$turn_held ;;
      "$LOAD_ROSE") ;;
      "$EXIT_INTERRUPTED") end_wait_on_interrupt ;;
      *) fail "cannot take a turn at the gate $gate$no_stack_note" ;;
    esac
  fi
  if ((waited >= wait_seconds)); then
    fail "no room within ${wait_seconds}s: $held_by$no_stack_note" "$EXIT_NO_ROOM"
  fi
  pause_seconds=$((wait_seconds - waited < poll_seconds ? wait_seconds - waited : poll_seconds))
  sleep "$pause_seconds" &
  sleeper=$!
  wait "$sleeper"
  sleeper=""
  waited=$((waited + pause_seconds))
done

[[ -z $wait_only ]] || exit 0

exec setpriv --pdeathsig TERM bash -c "$PARENT_GUARD" probe-run \
  "$starter" "$EXIT_PARENT_GONE" "$guard_refused_message" "${BASH_SOURCE[0]}" "$SUPERVISE_MARKER" "$forwarded_ports" "$kill_after" "$cap" "$@"
