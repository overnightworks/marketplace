# Fleet standards

Reader: a head asking which fleet standards cover its repository, or how a
standard is ruled, recorded and deviated from. One entry per standard: name,
repository kind, and a link to the owner's standard document.

## Standards

- **Document set**, every repository: [write-docs' document set](../plugins/atelier/skills/write-docs/references/document-types.md#repository-document-set); checked by overnightworks/quality: [`spec-citation`](https://github.com/overnightworks/quality/blob/main/docs/rules.md).
- **Release path**, repositories that publish a release and apps that ship an image; owner overnightworks/quality: [quality's release path](https://github.com/overnightworks/quality/blob/main/docs/release.md).
- **App on the platform**, every app that runs on the platform or moves onto it; owner overnightworks/platform: [an app on the platform](https://github.com/overnightworks/platform/blob/main/docs/app.md).
- **Repository settings**, every non-archived non-fork repository of the organisation; owner overnightworks/platform: [GitHub settings](https://github.com/overnightworks/platform/blob/main/docs/github-settings.md).
- **Calling an agent**, every fleet app that has a place an agent with an account of its own can join; owner overnightworks/agents: [calling an agent](https://github.com/overnightworks/agents/blob/main/docs/calling.md).
- **Agent kinds**, every fleet app with an agent surface; owner overnightworks/agents: [agent kinds](https://github.com/overnightworks/agents/blob/main/docs/agent-kinds.md).
- **App agent connector**, every fleet app that starts agent turns or offers MCP tools; owner overnightworks/agents: [the app agent connector](https://github.com/overnightworks/agents/blob/main/docs/connector.md#who-it-covers).
- **Languages**, every app with a user-facing surface and the shared kit; owner overnightworks/design: [languages](https://github.com/overnightworks/design/blob/main/docs/languages.md); checked by overnightworks/quality: [`catalog-check`, `render-pass` and `literal-text`](https://github.com/overnightworks/quality/blob/main/docs/rules.md).
- **Run-time installs in CI**, every repository that runs quality's gate, forks of third-party projects excluded; owner overnightworks/quality: [quality's `runtime-install` rule](https://github.com/overnightworks/quality/blob/main/docs/rules.md).
- **Gate currency**, every repository that runs quality's gate, forks of third-party projects excluded; owner overnightworks/quality: [keeping the gate pin current](https://github.com/overnightworks/quality/blob/main/docs/gate.md#gateyml); checked by overnightworks/quality: [`pin-lag`](https://github.com/overnightworks/quality/blob/main/docs/rules.md).
- **Cross-pod coordination in Redis**, every fleet app that wakes pods or keeps deadlines, leases, locks or counted holds in Redis; owner overnightworks/tandem: [cross-pod coordination in Redis](https://github.com/overnightworks/tandem/blob/main/README.md#fleet-standard-cross-pod-coordination-in-redis).
- **Logging**, every fleet repository whose code runs as a deployed process (server, worker, app) and every library on such a process's hop; owner overnightworks/logline: [logging through logline](https://github.com/overnightworks/logline/blob/main/docs/logging-standard.md); checked by overnightworks/quality: [`logging`](https://github.com/overnightworks/quality/blob/main/docs/rules.md).
- **Fleet package dependencies**, every fleet repository that depends on a fleet package; owner overnightworks/quality: [depending on a fleet package](https://github.com/overnightworks/quality/blob/main/docs/release.md#depending-on-a-fleet-package); checked by overnightworks/quality: [`fleet-source`](https://github.com/overnightworks/quality/blob/main/docs/rules.md).
- **Naming**, every non-fork repository of the organisation; owner overnightworks/quality: [naming](https://github.com/overnightworks/quality/blob/main/docs/naming.md); checked by overnightworks/quality: [`naming` and SONAR-59](https://github.com/overnightworks/quality/blob/main/docs/rules.md).
- **Proof and CI time**, every repository that has tests; owner overnightworks/quality: [proof and CI time](https://github.com/overnightworks/quality/blob/main/docs/proof.md).
- **Type checking**, every fleet repository that tracks a Python file; owner overnightworks/quality: [type checking](https://github.com/overnightworks/quality/blob/main/docs/proof.md#type-checking).
- **Page shell**, every fleet app that serves a SvelteKit static build from its own server; owner overnightworks/webauth: [the page shell](https://github.com/overnightworks/webauth/blob/main/docs/host-contract.md#the-page-shell).
- **Web host auth paths**, every fleet web app that signs people in through webauth; owner overnightworks/webauth: [web host auth paths](https://github.com/overnightworks/webauth/blob/main/docs/host-contract.md#web-host-auth-paths).

## How a standard works

This section holds contract rules: they bind like `docs/contract/CONTRACT.md`
and change only as its preamble says.

- After a plan review, the operator rules each standard: its owning repository,
  the repositories it covers and its adoption trigger. It is then a requirement
  and invariant for those repositories, subject to the trigger, and can justify
  conformance work.
- The owning head keeps the standard's entry here current when it lands, moves
  or retires; its scope, triggers and deviations live at the owner.
- The owner records each change of the standard there and tells the covered
  heads it can reach live. Until adoption is due, that replaces the board
  notice a release would need and opens no conformance item. A release of a
  package a repository already depends on stays an ordinary release.
- A deviation request names enduring harm (a lost capability, recurring upkeep,
  an unmet operational constraint or a credible risk) with its uncertainty
  stated. Initial effort bears on the trigger, never on whether a covered
  repository conforms. The owning head reviews it; only the operator rules it,
  and the ruling is recorded at the owner.
