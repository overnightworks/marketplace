---
name: pc-security
description: Find keys, tokens and passwords lying in the operator's home where they should not, and report them as file, line and rule, never as a value. Use only when the operator types /pc-security.
disable-model-invocation: true
---

# PC security

Scans the files of the operator's home for secrets with quality and ends in one
private page. The page maps where things lie, so it never goes to a public
repository, an issue, a pull request or claude.ai.

1. Run the script and read only the page it names:

   ```sh
   python3 ${CLAUDE_SKILL_DIR}/scripts/scan_home.py
   ```

   Exit 0: no finding stands. Exit 1: a finding stands. Exit 2: the scan failed
   and kept nothing; the line on stderr says why (a missing or older quality
   names its upgrade). Exit 130: interrupted, nothing kept. A routine run
   hands quality only the files changed since the last run; a full scan runs
   on the first run, after quality changed and once a month. `--full` forces
   one; a full scan of a large home takes long and keeps nothing until it ends.
2. Read the page, `page.md` in `${XDG_STATE_HOME:-~/.local/state}/pc-security`.
   It holds the scan kind, the last full scan, the findings as file, line and
   rule, what was not scanned by reason, and the stores. Stores such as `~/.ssh`
   and browser profiles are listed by name, mode, owner and date and never
   opened.
3. Tell the operator the findings and the rights that are too broad on the
   stores. For a finding the fix is to rotate the key and then remove it from
   the file.

Never open a file a finding names, never read the state file, never print or
paste anything from the page into an issue, a pull request or a comment. Until
platform#885 keeps an agent from reading the operator's home, this sentence is
a tripwire for a cooperative agent and not a boundary: the script never shows a
value, and nothing else stops a model that opens the file.

Binary files and archives are not looked into; the page says so.
