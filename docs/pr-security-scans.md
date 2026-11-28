# Pull request security scans

This workflow adds two independent checks for pull requests targeting `main`:

- **CodeQL** runs the default queries for JavaScript/TypeScript and Ruby (`build-mode: none`). It also runs on pushes to `main` to establish and refresh the default-branch baseline. `workflow_dispatch` is available for manual runs. The CodeQL job alone receives `security-events: write`; all other jobs inherit only `contents: read`.
- **Dependency Review** reports dependency changes with a stable job name and fails on high or critical vulnerabilities in unknown, runtime, or development scopes. It runs only for pull requests. It does not check out repository code or post review comments.

Both use `ubuntu-24.04`, explicit job timeouts, and immutable action commit pins. Checkout persists no credentials. The workflow deliberately has no path filters: changes to any repository path can affect application or workflow security. It uses `pull_request`, not `pull_request_target`, so untrusted PR code never runs with the base repository's write token or secrets. No secrets are configured or required by these jobs.

## Forks and Dependabot

For a public fork PR, GitHub sends the `pull_request` event to the base repository and gives the workflow a read-only `GITHUB_TOKEN`; first-time contributors may need maintainer approval before the workflow runs. GitHub documents a code scanning upload exception for runs triggered by `pull_request`, even though branch uploads normally require `security-events: write`. The PR results appear in a check on the pull request. Dependabot PR workflows also receive a read-only token, and GitHub explicitly recommends `pull_request` rather than `push` to upload their code scanning results. Neither case needs elevated fork token permissions. Verify actual result publication and enforcement in Hestia before making checks required.

Sources: [GitHub Actions fork PR events](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#pull-request-events-for-forked-repositories), [Code scanning upload permissions and Dependabot](https://docs.github.com/en/code-security/reference/code-scanning/troubleshoot-analysis-errors/resource-not-accessible), and [Code scanning workflow triggers and PR checks](https://docs.github.com/en/code-security/reference/code-scanning/workflow-configuration-options#scanning-pull-requests).

## Activation and prerequisites

The repository's default CodeQL setup is not configured. Keep it separate from this advanced setup: configure neither a second default setup nor another workflow that duplicates analysis. First observe real pull-request runs (including untrusted fork PRs and Dependabot) and reports from pushes to `main`. Confirm CodeQL results are uploaded and associated with the intended commits, and confirm the Dependency Review check appears consistently. Hosted behavior, repository settings, action availability, upload permissions, and actual alert/check publication cannot be established by local linting.

[Dependency Review](https://github.com/actions/dependency-review-action/tree/v5.0.1#readme) requires an enabled dependency graph and access to its diff API. Confirm a successful dependency comparison on a hosted PR before requiring the check; a successful administrator API request does not establish what the Actions token can access.

Only after observing real runs, use a ruleset targeting `main` to [require code scanning results](https://docs.github.com/en/code-security/how-tos/find-and-fix-code-vulnerabilities/manage-your-configuration/set-merge-protection) for CodeQL with **Security alerts: High or higher**. Separately, require the **Dependency Review** status with GitHub Actions as its expected source. A green workflow/job alone does not establish that CodeQL findings are absent or that results were uploaded; use the code-scanning-results requirement. Do not require checks until their fork and Dependabot behavior is confirmed in this repository. Advisory AI reviews are separate and out of scope.

## Security boundary

This is CI policy for detecting issues in submitted changes, not an application security design or a change to Hestia's encryption, authorization, or data-handling guarantees. No Proton-derived application security decision is proposed, so this does not alter `docs/security-decisions.md`. Workflow trust is limited to the unprivileged `pull_request` context, read-only permissions except CodeQL's narrowly scoped result upload permission, and pinned third-party actions. Review pin updates and hosted behavior as part of maintenance.
