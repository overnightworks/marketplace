# Decision cards

Reader: a head writing or revising an operator question as an option line. The
card's keys, limits and mechanical refusals belong to aco: read the
[body-block spec "Option lines" (BODY-95..BODY-103)](https://github.com/overnightworks/aco/blob/main/docs/specs/body-block.spec.md)
in the aco repository, and pipe the body through `aco check -`. This file holds only
what `aco check` cannot judge. The operator's wish: a card he decides at a glance,
always in the same structure. Why no judged field carries an identifier:
`atelier:design-interface`, section "Tool board" (an identifier is detail behind
one fold, never reading matter).

## 1. Question

Before writing a card, read the repository's `AGENTS.md` and the earlier
rulings (the `read_rulings` tool across the boards, as the `aco` skill's Item
bodies says, and `aco rulings <n>` on one item), and write no card an existing
sentence answers.

One plain sentence about the person's outcome, in the operator's language, short enough
to read in one breath. It asks what the person gets or loses, never which mechanism to
pick. Test: a reader who knows nothing of the repository can say what a "yes" changes
for them.

Not: "Soll der Resolver Zeilen über den Revisions-Hash binden?"
But: "Soll dein Song beim Sprung zum Ursprungs-Take offen bleiben?"

## 2. Plain fields

- `problem` says what a person loses, risks or cannot do today, never what the code
  lacks. If no person is hurt, the card is not a product question.
- `rollback` (only beside `recording`, section 3) says in the person's words what is
  undone if he rejects the recording, in at most 20 words, and is judged like `problem`:
  a person can say what his "no" undoes.
- No field that aco judges (BODY-95) names a repository or carries an internal label:
  a ruling, slice, spec or item ID, or a word only the team knows ("der E8-Satz").
  Say what the thing does instead.
- Technical names, paths and numbers stand only in `contract` (aco BODY-100 leaves it
  unjudged), where the head binds itself to what "yes" builds.

## 3. Pictures and recordings

A card's pictures are optional; the rules below apply to a picture that is given.

The TODAY `picture` shows today as it is. This file carries no SVG skeleton,
because each card draws its own case.

- The `caption` says what the picture shows ("Der Browser springt selbst, dabei geht der
  Song verloren"), never only "Heute".
- A result picture on an option has no caption of its own: that option's `effect` line
  is its caption.
- Frames inside a before-after picture are captioned with what happens between them
  ("Klick", then what follows), not with "Vorher" and "Nachher".
- Picture safety rules are aco's; read them there.
- The board shows a picture as an image, so the board's colours and `currentColor`
  do not reach it: give the SVG its own `<style>` with a
  `@media (prefers-color-scheme: dark)` rule. aco refuses `url()`, so `marker-end`
  arrowheads do not work; draw arrowheads as paths.
- Columns made of spaces need `white-space:pre` on `text`; on `svg`, Chrome collapses them.

A card may instead present a recording of the real surface. aco's
`docs/specs/recording.spec.md` owns the command and the store; the rules for the card:

- `recording` and `rollback` go together on every option line (BODY-138..BODY-140),
  never one alone.
- The digest is copied from the lane result: the `recording.digest` of the tester's
  history entry of the surface PASS, with its `tip` showing which tip was driven. It is
  never typed or recomputed. An entry with `recording.gap` or none has no recording to
  present; the card then carries none.
- A line that presents a recording takes no default answer (RULE-46).
- The question check, a fresh agent briefed from this section, compares the card's
  digest with the lane result's and drops a card whose recording digest is missing or
  differs. aco's `ask` only proves that the store holds the file, so this comparison is
  the check's alone.

## 4. Faithful options

Each option is something the head would really build; no straw option makes the
recommendation look good. "As today" (`same_as_today`) stays whenever it is a real
choice.

- `effect` says what happens.
- `notice` says what the person sees, in "du" voice.
- `cost` is honest, for the recommended option too: effort, risk, what it blocks.
- `undo = "final"` marks what cannot be undone; `undo_how` names the way back where
  one exists.
- No option text claims to be recommended ("Empfohlen" in `notice`): only `recommended`
  and `reason` say that.
- No option breaks a law or a ruled sentence; an option that proposes to change a
  ruling is allowed only on a card that quotes it and says what changed since.

## 5. Recommendation

`reason` comes from evidence: what was measured, read or ruled. A quoted ruling is
verbatim and dated. It carries no process talk ("die Zeile wartet auf dein
gesprochenes Wort"); the reader decides the card, they do not need to hear how the
board works.

The recommendation is the cleanest option ([contract, Cleanest solution](https://github.com/overnightworks/marketplace/blob/main/docs/contract/CONTRACT.md#how-to-decide)); a cheaper one
is recommended only with its limit named. One principle that answers several lines is
asked once, in one line.

## 6. What a head never guesses

The lines that reach the operator, and the ones that wait for his spoken word, are listed in the contract's
[How to work](https://github.com/overnightworks/marketplace/blob/main/docs/contract/CONTRACT.md#how-to-work),
[Role](https://github.com/overnightworks/marketplace/blob/main/docs/contract/HEAD.md#role)
and [Items](https://github.com/overnightworks/marketplace/blob/main/docs/contract/HEAD.md#items). A card never states them again, and a head never fills such a line itself; every other line it decides at once. A release of
reviewed, green work and a landing's hour are never a card: the contract gives them to
an agent.

## 7. Unclear

The operator sent a card back (`aco rule <n> --line <k> --unclear`, see SKILL.md). The
line stays open and carries `returned_on` and, when he gave one, `returned_note`.

1. With a note: read it, and revise the card so it answers that note.
2. Without one: check the card against sections 1 to 5 and rewrite whatever fails.
3. Remove `returned_on` and `returned_note` only in the same edit that revises the
   card, and set `asked_on` to that day in it: a card asked again is a new question
   to the operator, and the board shows the newest first. Pipe the new body through
   `aco check -` first.

Never answer an unclear card by explaining it in chat: the card is the answer.
