export const TEST_LAYER_RULE_D1 = `D1 (one behaviour, one test, at the lowest layer that can prove it; a flow test proves a path once, its variants are parametrized unit or integration tests; a branch a flow test reaches gets no mirror unit test)`
export const TEST_SHAPE_RULE_D3 = `D3 (cases that differ only in data are one parametrized test whose case ids state the behaviour; shared arrangement lives in fixtures and builders)`
export const REUSE_JUDGMENT_RULE = `Judge it: new code that repeats existing code the search should have found is a blocking finding.`
export const SPEC_ID_LINE = `For each spec ID whose rule sentence or citing test the range adds, changes or deletes (\`git grep -w <ID>\` finds both): ` +
  `a change to the sentence that no line of the Contract states is a blocking finding; ` +
  `so is a citing test that does not prove its sentence, reported only with one behaviour change that breaks the sentence while its citing tests pass.`

// The reviewer is the only brake until a ratchet checks these.
const STOPGAP_LINE =
  `Refuse (blocking defect) a new test whose name does not state the behaviour it pins; ` +
  `and a new patch or monkeypatch at an import location or on a private attribute where a fake on PATH or an injected port works.`

const TEST_VOLUME_LINE =
  `If the range adds more than three test lines for each source line, or test lines and no source line (git diff --numstat over the range; test files are those under a tests directory or named as tests), ` +
  `name your verdict on ${TEST_LAYER_RULE_D1} ` +
  `and on ${TEST_SHAPE_RULE_D3}; under that ratio name D1 and D3 only for a finding, with no verdict line otherwise.`

// Only the first round of a run that built has the builder's text; a run started with pr and tip says so instead of inventing one.
function reuseParagraph(A) {
  if (A.after !== 0) return ''
  if (!A.reuse) return 'No build ran in this run, so no builder reuse text exists.\n\n'
  return `The builder reports its reuse search:\n${A.reuse}\n${REUSE_JUDGMENT_RULE}\n\n`
}

export function reviewerBrief(A, role, range) {
  return `You are the ${role} for work item #${A.item}: a fresh, independent reviewer who did not write this change. ` +
    `Contract:\n${A.contract}\n\nReview ${range}.\n\n${reuseParagraph(A)}${testerParagraph(A)}${claimParagraph()}${A.blockingLine}\n\n${STOPGAP_LINE}\n\n${SPEC_ID_LINE}\n\n${TEST_VOLUME_LINE}\n\n` +
    `verdict is APPROVE with no blocking findings, REVISE with at least one, or architectural when the cut itself is wrong.`
}

// The brief paragraph on the claim: aco's scope check decides it, and a lane-shared path counts as inside it.
function claimParagraph() {
  return "aco's scope check decides the claim, so it is no blocking finding. A path the lane-shared line of `aco brief` lists counts as inside the claim. " +
    'If a finding must name the claim, give it kind **claim**: it is dropped. Whether the change belongs in the lane and every defect, test-gap or docs problem in a path are findings of their own kind.\n\n'
}

// The most characters of the lane's e2e argument the first review's brief quotes.
const TESTER_DRIVE_LIMIT = 1500

// Only the first round names the tester: later rounds judge a delta the first review already framed.
function testerParagraph(A) {
  if (A.after !== 0) return ''
  if (A.e2eNone) {
    return `No tester drives this lane: the head declared that it changes nothing a person or agent drives, because: ${A.e2eNone}\n` +
      `CI and this review are the proof. A changed command or entry point (a script, a CLI, a route, a workflow) is blocking: name it, since only a tester run could prove it.\n\n`
  }
  const drive = A.e2e.length > TESTER_DRIVE_LIMIT ? `${A.e2e.slice(0, TESTER_DRIVE_LIMIT)}\n[cut here: the lane's e2e argument is longer]` : A.e2e
  return `This is the first review: a tester drives the change through its real entry point after this review; the lane asks it to drive:\n${drive}\n` +
    `A proof only that drive produces (a browser proof, a live run, a screenshot) is not a finding at review: name that line as "left to the tester" in your report. ` +
    `A line neither the diff nor that drive proves stays blocking.\n\n`
}
