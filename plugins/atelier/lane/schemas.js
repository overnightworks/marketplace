// The criterion the briefs and the schemas state for a follow-up the fixer resolves in place; the contract's section "Reviews" owns it.
export const IN_PLACE_RULE = 'it sits in a file the lane already changed, its fix cannot change behaviour outside the reviewed diff and it takes about ten lines'
export const FINDING_STAGE_NAMES = ['review', 'gate', 'ci', 'test']
// The finding and follow-up schemas every reviewer, tester and fixer answers in.
// A finding carries the rule it breaks and the evidence for it, so a fixer never acts on a bare assertion. Its kind
// decides what proves the fix: a defect's test fails before it, a test-gap's test fails under a named mutation.
export const FINDING_KINDS = ['defect', 'test-gap', 'docs', 'claim']
export const TEST_GAP_ENTRY_POINT_RULE = `a test beside its real entry point (a private reader or helper instead of the surface the contract names) included, because that behaviour has no test at its boundary; its proof is a mutation, as for any test-gap.`
export const TEST_HYGIENE_RULE = `Hygiene in test code (a needless monkeypatch, a new test whose name does not state the behaviour it pins) is a **defect** whose proof is the diff, not a mutation; it carries no test draft.`
export const FINDING = {
  type: 'object',
  required: ['where', 'kind', 'text', 'rule', 'evidence'],
  properties: {
    where: { type: 'string', description: 'file:line, or the check or scenario name' },
    kind: { type: 'string', enum: FINDING_KINDS, description: 'defect: the code breaks a rule or its promise; test-gap: a behaviour without a test, the code is right and only the test pinning it is missing; docs: only text is wrong; claim: any remark about the claim, which the scope check of aco decides and the lane drops from the answer of a review or gate part (a real problem in a file is its own defect, test-gap or docs finding)' },
    text: { type: 'string' },
    rule: { type: 'string', description: 'the contract sentence, spec criterion, repository rule or check it breaks' },
    evidence: { type: 'string', description: 'what was observed: the code, the output, the failing log lines' },
    repro: { type: 'string', description: 'a command that shows it, when there is one' },
    testDraft: { type: 'string', description: 'path of a drafted failing test, when the finding can be automated stably' },
  },
}
export const FOLLOWUP = {
  type: 'object',
  required: ['where', 'text', 'owner'],
  properties: {
    where: { type: 'string' }, text: { type: 'string' }, owner: { type: 'string', description: 'owning item #n, or "distributor"' },
    stage: { type: 'string', enum: FINDING_STAGE_NAMES, description: 'the stage that raised it; the lane sets it on every follow-up it reports' },
    inPlace: { type: 'boolean', description: `true when ${IN_PLACE_RULE}: the lane's fixer resolves it in place; the head's foldIn leaves it out, since naming a follow-up there counts as in place` },
  },
}
// A reviewer or tester must classify every follow-up it reports; the head's foldIn input check reads FOLLOWUP, which leaves inPlace out of its string fields.
export const REPORTED_FOLLOWUP = { ...FOLLOWUP, required: [...FOLLOWUP.required, 'inPlace'] }

export const BLOCKING_LINE =
  `Mark every finding **blocking** or **follow-up** as the contract's section "Reviews" defines them, the tripwire exception included. ` +
  `Reproduce a behaviour on origin/main before calling it pre-existing; each follow-up names its owning item (#n) or "distributor" and sets inPlace true only when ${IN_PLACE_RULE}. ` +
  `Every blocking finding names the rule it breaks and the evidence you observed; a finding you cannot back with evidence is not blocking. ` +
  `Every blocking finding names its kind: **defect** when the code breaks a rule or ` +
  `does not do what the contract, its docs or its own text promise — a mismatch between promise and code is defect unless the contract says the code is right, ` +
  `and then it is **docs**, as is any finding where only documentation or a comment is wrong; **test-gap** when the code already does what the contract says ` +
  `and a behaviour has no test that pins it, ${TEST_GAP_ENTRY_POINT_RULE} ${TEST_HYGIENE_RULE} ` +
  `Kind **claim** is for any remark about the claim, which aco's scope check decides: a review's or gate's claim finding is dropped, so a real problem in a file is a defect, test-gap or docs finding instead.`

export const findingKey = (f) => `${f.where}::${f.text}`
// A finding from a run that predates kinds (a resumed run) keeps the rule it was raised under.
export const kindOf = (f) => f.kind || 'defect'
export const listFindings = (list) => list.map((f, i) =>
  `${i + 1}. ${f.where} — ${f.text}\n   kind: ${kindOf(f)}\n   rule: ${f.rule}\n   evidence: ${f.evidence}` +
  (f.repro ? `\n   repro: ${f.repro}` : '') + (f.testDraft ? `\n   test draft: ${f.testDraft}` : '')).join('\n')
// The path of a finding is the first word of its `where` when that word is a path (it holds a slash or an extension), cut at a comma, a parenthetical label or its first colon (a line number or a symbol follows); a `where` that starts with free text, such as a CI check name, has none and gives ''. The one rule the printer's match, the lane's own-finding match and the printer's input digest share.
export const findingPath = (where) => {
  const text = String(where).trim()
  const word = /^[^\s,(]*/.exec(text)[0]
  const isPath = word.includes('/') || /\.\w+(?=:|$)/.test(word)
  return isPath ? word.split(':', 1)[0].toWellFormed() : ''
}
