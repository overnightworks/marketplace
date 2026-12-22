# Document types

Owner of the type model that write-docs, visualize and docs-cleanup share.
Each document has exactly one type; a document that needs two becomes two
documents that link each other. A document's path names its type; elsewhere its
content does.

Sources: Diátaxis <https://diataxis.fr/>; arc42 <https://arc42.org/>. The
examples below use a fictional "Acme Notes" product.

## Pick the type

| Reader is... | Needs | Type |
|---|---|---|
| working, needs a fact | exact description | reference |
| first-time visitor of a repo | what, how to start | README |
| on call, something is wrong | actions under pressure | runbook |
| engineer changing the system | structure and runtime picture | architecture overview |
| anyone deciding what the product should do | what it does, for whom, what it is not | vision |

Reference is a Diátaxis type; the other four are operational types that mix
the Diátaxis modes in a fixed, conventional shape; a mockup is a picture, not
text. A tutorial, how-to guide or explanation is no file of its own: write it
as a mode inside the README (the example), a runbook (the steps) or the
architecture overview (the reasons).

## Reference

Use for: facts looked up, not read through. Structure mirrors the thing
described; ideally derived from code, schema or `--help`.

Skeleton:

```markdown
# <Thing> reference
One-sentence description.
| Name | Type | Default | Meaning |
Per entry: constraints, errors, one minimal usage line.
```

Example: "`--with <user>`: string, required. Share target. Errors: `E_UNKNOWN_USER`
when the user does not exist."

Picture: a state or sequence diagram only where the order is the rule.

A string another tool matches is a contract: the reference states it and a
test pins it. A fact about an external tool names the version it was measured
on and the command that re-measures it; a new release is re-measured, not
trusted.

A rule states one promise: one trigger and one outcome. It reads alone and names
no module or function. A rule a change adds or edits holds at most 40 words;
each table row counts as one rule, and a rule no change touches is not counted.
What a printed message must tell, where someone relies on it, is a rule with a
citing test. Its exact wording is a rule only where the product owner decided or
confirmed it, also afterwards, or another tool matches it; otherwise the wording
belongs to the code and tests assert the outcome.

Mistakes: opinions, tutorials or rationale inside entries; hand-written copies
of what a generator or the code already states; incomplete or inconsistent
entry shape.

## README

Use for: the front door of a repository or package. Answers what it is and how
to start, then links out.

Skeleton:

```markdown
# <name>
One sentence: what it is, for whom.
## Install / Quick start   <- minimal working path
## Documentation           <- links to the reference and runbooks
## Contributing / License  <- links
```

Example: "# acme-cli. Command-line client for Acme Notes. `pip install acme-cli`
then `acme login`. Docs: docs/. Licence: MIT."

Picture: at most one context diagram; a screenshot where there is a surface.

Mistakes: a full manual in the README; install steps that were never run;
duplicating facts that live in docs/.

## Runbook

Use for: a known operational situation, read under stress. One alert or task
per runbook.

Skeleton:

```markdown
# Runbook: <alert or task>
Symptom: what the responder sees. Impact: who is affected.
## Check    <- command and expected output
## Fix      <- numbered, one shipped command per step, with rollback
## Escalate <- when and to whom
```

Example: "Runbook: sync lag above 5 min. Check: `acme ops lag` prints seconds.
Fix: 1. `acme ops restart-sync`. 2. Re-check; expect below 60. Rollback: none
needed. Escalate: if lag persists after 10 min, page the platform owner."

Picture: a flow chart for diagnosis.

Mistakes: prose instead of commands; a shell sequence to copy by hand instead of
a script the repository ships; steps never rehearsed; no expected output; no
rollback or escalation; explanation that belongs elsewhere.

## Architecture overview (arc42-lite)

Use for: the structure and runtime picture an engineer needs before changing
the system. arc42 defines twelve sections; "lite" here is a deliberate
reduction to the sections that answer a change-maker's questions, in
arc42's order; sections 6 and 7 are the fleet's own. Diagrams follow the
visualize skill.

Skeleton:

```markdown
# <System> architecture
1. Context and Scope        <- who and what is outside; context diagram
2. Building Block View      <- containers/components and their jobs
3. Runtime View             <- the core flow as one sequence diagram
4. Deployment View          <- where the blocks run
5. Crosscutting Concepts    <- Trust, the proof strategy, and auth, errors or
                               persistence where they matter; one paragraph each
6. Constraints and reasons  <- invariants no single line carries, each with its
                               reason
7. Not chosen               <- one present-tense line per alternative that keeps
                               coming back: why not, and the condition that
                               reopens it
8. Risks and Technical Debt <- known weak points
```

Example for section 1: "Acme Notes serves editors in a browser and syncs
through the API. Outside: the identity provider (login) and the mail service
(invites)." plus the context diagram.

Picture: a context and container diagram, one sequence diagram for the core flow.

Mistakes: a diagram per class instead of per question; plans described as
current structure; deployment detail nobody decides on; sections left as
template headings.

## Vision

Use for: what one product does and should be able to do, explained on its own.
It binds once the operator has ruled its text; the commit landing it names where
(`CONTRACT.md`, Rulings bind). One that no commit traces to his words is a draft,
brought to him as a card with the decision that needs it.

What it should be able to do is its end state as if built anew, unbounded by
today's limits; a vision stating only today's product is unfinished.

Skeleton:

```markdown
# <Product> vision
## What it does             <- what it can and should be able to do, phrased well, never quoted
## Who uses it today
## Deliberate non-goals
```

"Who uses it today" names people and products, not a list of dependent
repositories: those are read from manifests (`docs/contract/HEAD.md`, Product),
and only a dependency no manifest shows stands here. When nobody uses the
product yet, the section says so in one line.

Limits: the document set's budget. The vision explains the product on its own:
it names no other app outside "Who uses it today", and no technical detail or
how it works; the architecture overview holds those, and what spans apps
belongs in the platform's vision. No plans, phases or status, because those
rot: they belong in items.

Example: "# Acme Notes vision. What it does: lets a team edit notes together
without ever losing a line, and shows who changed what. Who uses it today: the
support team (daily editing) and the `acme-cli` command-line client. Deliberate
non-goals: not a wiki, no public pages."

Picture: none.

A blessed vision stays as blessed; a rewrite to this skeleton waits for the
operator's blessing. A draft takes each section from the operator's intent, the
README or the rulings and phrases it well; a section none of them answers stays
out and goes to the operator as a question with the draft, never invented.

Mistakes: a roadmap or status list; quoting the operator instead of phrasing
his intent; another app named outside "Who uses it today"; a technical detail
or how it works; a section invented or left as an empty heading; wording the
operator never blessed.

## Mockup

Use for: the decided picture of one surface, frozen before its build. One file
per surface; a newer mockup replaces the older one in the same change,
and the item names it, so there is no index. The landing that finishes the
surface deletes it; a later change starts from a screenshot of the real surface.

Picture: it is the picture.

Mistakes: a draft kept as current that no decision froze; a second file for the
surface; a mockup kept after its surface was finished.

## Repository document set

This section holds contract rules: the fleet standard for which documents
every repository carries. It covers every repository and is due at a
repository's first landing after it that changes a tracked Markdown file. hal
is exempt until it is archived; the exemption ends if its cutover is abandoned
or hal is unfrozen. The rule form is due instead at the pull request that moves
the repository's quality gate pin to the first quality release whose
`spec-citation` rule is always on, which converts the repository's documents and
test citations so every live spec ID is cited by a test.

| File | Type | Reader's question | Length | Picture | Carried |
|---|---|---|---|---|---|
| `README.md` | README | What is this, for whom, how do I start, where do I read on? | ≤ 1250 words | at most one context diagram; a screenshot where there is a surface | every repository; quick start is a section, not its own file |
| `AGENTS.md` | Agent guidance | What must I know here that neither the code nor the global contract tells me? | ≤ 100 lines and ≤ 4 KiB; `CLAUDE.md` = `@AGENTS.md` | none | every repository |
| `docs/VISION.md` | Vision | What does it do, what is its end state as if built anew, for whom today, what is it deliberately not? | ≤ 500 words | none | every repository |
| `docs/ARCHITECTURE.md` | Architecture overview (arc42-lite) | Which parts, who talks to whom, where are the boundaries and the trust? | ≤ 2200 words, with the sections of the skeleton above | context and container diagram, one sequence diagram for the core flow | every repository; a small repository keeps it to a few lines and one diagram |
| `docs/<contract>.md` | Reference | What exactly does the contract promise, and which test proves each rule? | one contract per file | state or sequence diagram only where the order is the rule | where others implement a contract, or where an app's own surface carries ruled sentences; generated where derivable; each rule carries the ID its test cites, in the rule form below |
| `docs/runbooks/<task>.md` | Runbook | Which command when, and how do I see it worked? | one task, one screen | flow chart for diagnosis | always for infrastructure, elsewhere where a reader operates something |
| `docs/mockups/<surface>.html` | Mockup | What does the decided surface look like? | one file per surface | it is the picture | from the decision that freezes it (`HEAD.md`, Pictures) until the landing that finishes its surface |

Rule form: a rule is a Markdown list item that opens with its ID and a colon, as `- CALL-26: ...`. An ID is capital letters and digits in hyphen-joined parts that end in a number (`CALL-26`, `REQ-AUTH-3`), unique in its repository and never reused. A table whose header row's first cell is exactly `ID` defines its rows' first-cell IDs wherever it stands. Every other table defines only under a rule's list item: the rule's continuation lines, nested lists and tables belong to it, and a row of such a table whose first cell is an ID defines that ID; prose between rules defines nothing. A retired rule stays as `- CALL-26 (retired).` and needs no test. A test cites a rule at the head of its docstring, after an optional `Spec:`, or at the head of its name (`it("CALL-26: ...")`), or, where a test has neither
(a shell or OpenTofu test, a CI job's `run:` script), in the form quality's
`spec-citation` reads. The rules of a contract others implement are cited by the implementers' tests.
A duty is a ruled sentence that only another party carries out or only an audit judges, so no test of
the owner can prove it: a list item that opens with `**<Who> duty:**`, as `- **Host duty:** ...`, without
an ID. The document's opening lines say once who proves or judges it, and it stands under an authority line
whose section holds a rule. What the owner's tests can prove is a rule.

A word budget counts every word of the file, split at white space, fenced code and diagrams included.

`AGENTS.md` has one shape, at the repository root only (the marketplace's
`docs/contract/CONTRACT.md` is the contract, not a repository file):

1. Line 1 is `# <repository name>`, the GitHub repository's name; nothing stands
   between it and the first section.
2. Then these sections in this order, each left out when empty:
   - `## Commands`: the task runner's own lister once (for example
     `mise tasks`), then one line for each check command and each command the
     operator must run (one that needs sudo or a secret he fetches): the exact
     command, its purpose and its precondition.
   - `## Rules`: one checkable sentence per rule an agent would break by reading
     the code alone: how a file or value changes, a generated file, a trap.
   - `## Owners`: who decides (a person, a head or another repository) and the
     kinds of decision the operator granted this repository's head.
   - `## Documents`: one backticked path per document, or one per directory of
     the set whose files are named by their task or contract (`docs/runbooks/`),
     each with "read when ...". Never an `@` import.
3. Never in it: an overview, a directory tree or a file inventory; a version,
   count or value that a manifest, lockfile or configuration holds; an
   inventory of what tests or CI prove; a description of a command's or
   component's behaviour beyond its one line; a copy of a contract rule; plans,
   open work or known gaps; history, dates or item numbers.
4. Removed text never moves into code (comments, `--help` texts, script
   headers). A ruled behaviour goes to `docs/<contract>.md` with the test IDs
   that prove it, an operator's procedure to a runbook, parts and reasons to
   `docs/ARCHITECTURE.md`; everything else is deleted, because the code and its
   tests own it.

A repository that serves several readers gives each contract its own reference
and each task its own runbook; the README routes each reader there. A document
is written in its reader's language, one language per document; a quoted wish
keeps the words it was spoken in.

The set's paths are exact; a file under another name or case is renamed to it.
No sentence carries its provenance (a date, a ruling marker, an item number),
except the Stand date of a legal page; a spec ID its tests cite names a rule,
not its origin. A section of ruled sentences opens, in the form quality's
`spec-citation` reads, with who decided them: the operator, a head, or the owner
of a contract others implement. The head's line covers only sentences a head decides under
`HEAD.md`, Role, never one an expectation list would hold for his spoken
ruling. A subsection's own line wins over its parent's. A sentence the operator
ruled stands only under his line; a section that mixes both carries his until it
is split. The product owner who confirms a printed wording is the operator
unless the repository's `AGENTS.md`, Owners grants that to its head. The landing
that removes a behaviour removes its ruled sentences and their tests.

A reference holds the sentences its section's authority decided, before the code
or by confirming existing behaviour afterwards. An existing behaviour becomes a
rule when someone outside the code relies on it, a rewrite could change it
unnoticed, and the authority confirms it; every other behaviour stays with the
code, and its tests assert the outcome.

Never in the tree: decision records; CHANGELOG, MIGRATING and HISTORY
(breaking changes go on the release page and into each dependent's release
item); plans, roadmaps, concepts and status tables (before the build they are
the item body); evidence logs; citations of records, rulings or items;
mockups of finished surfaces; prose that restates code; index files,
CONTRIBUTING, TESTING and llms.txt. A library's API reference lives in its
docstrings.

A rule enters the reference with the landing whose test proves it;
until then it lives in the item.

One picture per question. A diagram is code inside the document, Mermaid where
the host renders it (the visualize skill), never a binary image; a screenshot
shows only a real surface. The text beside a picture adds to it instead of
reading it aloud.

Overview documents (vision, architecture overview, README) stay abstract and
link down to the exact documents, never restating them.
