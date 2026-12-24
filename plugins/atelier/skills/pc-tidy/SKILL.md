---
name: pc-tidy
description: List what lies in the operator's home and in ~/git where his README names no place for it, and what lies misplaced in ~/git/tmp, with size, last change, a creator guess and a secrets scan per entry, and propose keep, add to the README or move to the Trash; on his word, move the listed entries he names to the Trash with gio after a permission prompt that shows every path, refusing the whole batch when one is not listed, touches a platform host path, holds a key store, a browser profile, an unpushed commit or a mount point. Use only when the operator types /pc-tidy.
disable-model-invocation: true
---

# PC tidy

Reads the places the operator's `~/README.md` names and lists every entry of the
home and of `~/git` that no row names and no git checkout or live
`<repository>-worktrees` directory owns, plus every entry of `~/git/tmp` that is
not `<repository>/<item>`. It ends in one private page. The page maps where
things lie, so it never goes to a public repository, an issue, a pull request or
claude.ai.

1. Run the script and read only the page it names:

   ```sh
   python3 ${CLAUDE_SKILL_DIR}/scripts/tidy_home.py
   ```

   Exit 0: the page is kept and no secret stands in a listed entry. Exit 1: a
   secret stands in one. Exit 2: the run failed and kept nothing; the line on
   stderr says why (a README without a place, a missing or older quality).
   Exit 130: interrupted, nothing kept.
2. Read the page, `tidy.md` in `${XDG_STATE_HOME:-~/.local/state}/pc-security`.
   Per listed entry it holds why it is listed, its size, its last change, creator
   hints, the files with a secret (each with its rules, their hits and first
   lines), and one proposal: keep, add to the README, or move to the Trash (never
   for a hidden entry or one that is or holds a key store or a browser profile,
   or one not measured to the end). Last come the README rows that name nothing
   that exists. Each unknown entry is scanned through `/pc-security`'s wrapper,
   which never shows a value.
3. Tell the operator the entries with their proposals. A creator hint is a best
   guess from names and dates and is told as one. The listing script changes
   nothing; the proposals wait for his word. Never edit or delete an entry.
4. When he names entries to go, move exactly those, each written as its
   absolute path below the home (the page shows `~/<name>`; a `~` is refused), in
   one call and in this form only:

   ```sh
   python3 ${CLAUDE_SKILL_DIR}/scripts/trash_entries.py /absolute/path ...
   ```

   A tool permission shows him every path in the command and asks once for the
   batch. A command longer than 4,000 characters is refused, nothing moved: the
   prompt may not show every name of a longer one. Tell him the list is too long for one
   confirmation with every name, that a part moved earlier stays moved if a
   later one is refused, and ask him for a shorter list; never split a list
   without his word. Any other command that contains `trash_entries.py` (a variable, a glob, a
   substitution, a redirect, a wrapper, an interpreter option, a second command)
   is refused. Never spell the script's name so that it does not contain
   `trash_entries.py`, and never copy it under another name: the permission
   does not cover that, so it is a tripwire for a cooperative agent and not a
   boundary. The script reads the listing anew, never the page, and refuses
   the whole batch, naming each path and its reason, when a path is not listed
   now; is, holds or lies under a path platform's `mise run host:paths` prints;
   is or holds a key store or a browser profile; holds a git commit no
   remote-tracking ref reaches or a repository git cannot read; holds a
   directory it cannot read; lies on another filesystem than the home Trash or
   holds a mount point; or when the host paths cannot be read. Otherwise it
   moves one path at a time with `gio trash` and stops at the first failure.
   It runs only under Claude Code. Exit 0: every path moved. Exit 1: refused,
   nothing moved. Exit 2: it cannot run, or a move failed and the rest stayed in
   place. Tell him what moved and what did not, how to restore and the 30-day
   sentence, as the report says. Uncommitted or untracked files in a clone, a
   bare repository's commits, a key directory nested below an entry
   (`backup/.ssh/`), an entry in use and a change since the page are not
   checked: name them to him when you know of one.

Never open an entry the page lists, never read the state file, never print or
paste anything from the page into an issue, a pull request or a comment. Until
platform#885 keeps an agent from reading the operator's home, this sentence is
a tripwire for a cooperative agent and not a boundary.
