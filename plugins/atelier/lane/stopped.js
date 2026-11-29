// The one paragraph that tells a build or fix step what a stopped step of the same lane left in git.
export const stoppedStepCommand = (startRef) => `git log --oneline ${startRef}..HEAD; git status --short`

export const stoppedStepFacts = (startRef) =>
  `A step of this lane may have stopped before you and left work in the worktree. Your start ref is ${startRef}; \`${stoppedStepCommand(startRef)}\` lists the commits since it and the uncommitted edits. ` +
  `Judge what you find and keep what is right; run the targeted tests before you keep a file the stopped step may have left half-written, and continue from there.`
