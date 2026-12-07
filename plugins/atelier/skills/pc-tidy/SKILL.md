---
name: pc-tidy
description: List what lies in the operator's home and in ~/git where his README names no place for it, and what lies misplaced in ~/git/tmp, with size, last change, a creator guess and a secrets scan per entry, and propose keep, add to the README or move to the Trash later; changes nothing. Use only when the operator types /pc-tidy.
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
   hints, the secrets found as file, line and rule, and one proposal: keep, add
   to the README, or move to the Trash later (never for a hidden entry or one
   that is or holds a key store or a browser profile, or one not measured to the
   end). Last come the README rows that name nothing that exists. Each unknown
   entry is scanned through `/pc-security`'s wrapper, which never shows a value.
3. Tell the operator the entries with their proposals. A creator hint is a best
   guess from names and dates and is told as one. Do not move, delete or edit
   anything: the script changes nothing and the proposals wait for his word.

Never open an entry the page lists, never read the state file, never print or
paste anything from the page into an issue, a pull request or a comment. Until
platform#885 keeps an agent from reading the operator's home, this sentence is
a tripwire for a cooperative agent and not a boundary.
