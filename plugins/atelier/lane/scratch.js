// The one sentence that keeps an agent of a lane out of what other lanes keep in the session scratchpad, for every agent that can write a file.
export const scratchFacts = (scratch) =>
  `The session scratchpad your host names is shared with other running lanes. Apart from the files this brief names and the commands it gives, write temporary files only in a directory of your own, made with \`mkdir -p ${scratch} && mktemp -d ${scratch}/own-XXXXXX\`, and delete no temporary file or directory outside it.`
