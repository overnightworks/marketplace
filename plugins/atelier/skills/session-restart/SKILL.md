---
name: session-restart
description: Close every open Claude session tab and start one fresh head session per repository that takes over from the old transcript and reports its state. Use when the operator switched accounts (/login), asks to restart, renew or replace all sessions or tabs, or to reopen the sessions an account switch, reboot, crash or power-off stopped.
---

# Session restart

Runs from a Claude Code head only: it reads Claude Code's session records and
opens gnome-terminal tabs.

The new sessions take over by reading the end of their predecessor's transcript.
The old sessions write no handover, which saves a whole round of tokens, and
nothing is lost, because the transcript and the items hold everything.

1. Dry run from the coordinating session, keeping its own pid:

   ```sh
   python3 ${CLAUDE_SKILL_DIR}/scripts/restart_sessions.py --keep $PPID --order "<the operator's words, verbatim>"
   ```

   `$PPID` of a Bash tool call is the running Claude process. The script lists
   one line per repository with the sessions it replaces. Two sessions on one
   repository become one new head that reads both transcripts. A record whose
   pid is held by another process, or by one in another pid namespace, is named
   as stale and never signalled.
2. Check the list. Every session marked MISSING has no transcript at the expected
   path, and every one marked DIRECTORY GONE has no checkout any more: it gets
   no new tab. Tell the operator before you go on.

   With no live session (after an account switch, a reboot, a crash or a
   power-off) the dry run itself lists the sessions that stopped: per repository,
   the newest operator transcript with its last write time, plus any session that
   ran beside it there. Only repositories whose last write is within a day of the
   newest write of an operator session are listed; an empty plan says so.
   `--after-reboot` lists the same, but leaves out a
   repository where a session ran after the boot. For heads that stopped
   earlier, while a session ran on, add `--stopped-at "YYYY-MM-DD HH:MM"`
   (local time, also while sessions are live) with the moment the operator
   names or the dry run shows for the sessions it left out. A repository written
   after that minute is left alone without a line, so name a minute after the
   heads stopped, round a vague time later, and check the listed last-write
   times against the operator's words. Neither flag reopens a repository with a
   live session. A directory under `~/git/tmp/` is no repository: no plan lists
   it and no session there is closed. Your own repository's old transcript stays
   with you: read its end. If the operator closed the tabs on purpose, ask him
   before `--apply`.
3. Run the same command with `--apply`. It goes one repository at a time. It
   closes the repository's tabs: it hangs up each tab's `bash -c` shell and
   terminates claude, then waits up to 10 seconds until no process with that pid
   and start time remains. A session started from an interactive shell keeps its
   tab at a prompt. Only then it opens the repository's gnome-terminal tab. Its
   first message quotes the order, which makes the session a
   head. It names the old transcripts and asks for a report of 0/10 per topic,
   what comes next, and what the head needs from the operator. Last, it opens
   the aco board in the browser (`aco board --url`), so the operator never
   needs its link.
4. A failure in one repository is printed with its directory and old transcripts
   and the others go on. The summary names each repository left without a new
   head and how to reopen it; tell the operator. The exit status is 1 then.
   Tell the operator how many tabs started. Use ListAgents to check that each
   repository shows a new session.

A plugin update that lands after the tabs started reaches a session only through
`/reload-plugins`, a CLI command only the operator can type; a session cannot run
it. Ask him to type it in each tab where no lane workflow runs.

Before anything else touches a lane whose run stopped, the new head continues it as
the atelier plugin's `workflows/lane.md` says under "The same run again".
