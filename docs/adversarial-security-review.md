# Adversarial security review

PR adversarial review and threat-model review use `gpt-6.2-sol` with a maximum of 3,200 output tokens per request, shared between reasoning and the structured findings. This raises the maximum potential cost per run; the separate three-pass PR review remains at 800 per pass. Project availability and access to this model have not been verified.

This Actions workflow is an advisory, not an approval, a complete audit, or a required check. It is separate from the existing [PR AI review](../.github/pr-review/README.md), CodeQL, and dependency review.

| Trigger | Scope | Provider use |
| --- | --- | --- |
| Public PR targeting `main` (opened, synchronized, reopened, or marked ready) | Verify the event's exact public base/head and project eligible changed lines. Look for changes to authorization, input validation, sensitive endpoints and data, and API/deployment defaults. | Provider review runs automatically and may incur provider charges. |
| `workflow_dispatch` on `main`, `mode=pr` | Same review, for the current revision of an open public PR specified by `pr_number`. | Provider review runs on trusted manual dispatch and may incur provider charges. |
| `workflow_dispatch` on `main`, `mode=threat-model` | Review the [checked-in asset and boundary inventory](security-review-context.md) on the trusted workflow revision. Identify potential gaps, with mitigations anchored to inventory lines. No PR number or alternate ref/path. | Provider review runs on trusted manual dispatch and may incur provider charges. |

Automatic and manual PR reviews are limited to PRs authored by `phoenixuprising` (GitHub user ID `249516`), not PRs merely updated by that account. A standalone threat-model dispatch does not review a PR and is unaffected.

Both jobs grant only `contents: read` and `pull-requests: read`. They check out the trusted workflow SHA with pinned actions and no persisted checkout credentials. They never check out or execute PR code or run install hooks. In PR mode the runner uses the short-lived GitHub Actions token only for allowlisted GitHub API reads: PR metadata, repository identity, and the exact base/head comparison. The token is not sent to OpenAI. Exact revision and compare data are checked again before rendering paid findings. A confirmed GitHub rate limit can retry once per request when GitHub advertises a wait of at most three seconds within the existing deadline; ordinary permission errors are not retried. The paid step reads `HESTIA_CODEX_KEY` from the existing `hestia-pr-ai-review` environment and sends it only in the authorization header to the fixed Responses endpoint. The API has no tools or execution privileges and cannot see the key in its prompt. Only the step summary is written: no comments, status updates via the API, artifacts, or raw model output.

The model receives bounded public-source excerpts as plaintext, not PR titles, descriptions, filenames, or repository credentials. Source is untrusted data and instructions within it must not be followed. Path and content screening is heuristic, not a guarantee against secrets or personal data. Do not put credentials or private records in source. `store:false` does not establish zero retention; review the provider project’s data controls and spend cap because provider calls are enabled by default for eligible PR events and trusted manual dispatches. Disable this workflow to stop its provider usage. The GitHub runner and trusted actions remain part of the trust boundary. Summary findings contain fixed impact and remediation text with validated source coordinates, not provider prose. A model can still overlook a risk or choose the wrong fixed rule.

Each finding selects a changed-line ID from the current input and a rule from the review taxonomy. Hestia supplies the matching hunk and severity locally and validates the result before rendering. The model may return zero to eight findings. If more than 256 changed-line IDs would be needed, request preparation fails rather than silently dropping lines.

## Review guidance and pins

These revisions inform the local instructions; CI neither downloads nor executes these skills.

- [Trail of Bits Differential Review](https://github.com/trailofbits/skills/blob/149d7b21f4067765b82e67029730b42d228ef4b4/plugins/differential-review/skills/differential-review/SKILL.md) and its [adversarial-modeler framing](https://github.com/trailofbits/skills/blob/149d7b21f4067765b82e67029730b42d228ef4b4/plugins/differential-review/agents/adversarial-modeler.md): look for weakened invariants, who can reach the affected boundary, and what harm a regression would cause. Require evidence on changed lines.
- [Trail of Bits Sharp Edges](https://github.com/trailofbits/skills/blob/149d7b21f4067765b82e67029730b42d228ef4b4/plugins/sharp-edges/skills/sharp-edges/SKILL.md): check whether new public APIs and configuration defaults fail closed and make safe use the easy choice.
- [ECC Security Review](https://github.com/affaan-m/ECC/blob/4adeee6732a12d1540f49a4d50a38ce8c97f9a53/.agents/skills/security-review/SKILL.md): check resource authorization, request validation, secret handling, and exposure of sensitive endpoints or data.
- [OpenAI Security Threat Model](https://github.com/openai/skills/blob/49f948faa9258a0c61caceaf225e179651397431/skills/.curated/security-threat-model/SKILL.md): map assets, entry points, actors, boundaries, and expected controls. A human validates assumptions against the real deployment and decides if the inventory missed anything.

The CI adaptation omits tool use, history, caller tracing, interactive questions, and exploit development. The PR pass only sees selected hunks and nearby context; the threat-model pass sees the fixed inventory, not the repository or running service. Both report coverage explicitly.

## Triage and verification

1. Check **coverage and status** first. Provider-free, partial, or unavailable output is not a clean result. Runner or provider failure fails the job with an unavailable summary; valid findings alone never fail it. If a revision changed, use the fresh run. For an oversized or screened-out change, review the omitted surface manually; do not weaken screening.
2. Check every finding against the reported revision, including the old side for a removed line. Verify the affected boundary, who can reach it, and the actual data or integrity impact. Assign a maintainer to confirm high-severity findings and add regression coverage with any fix. Keep sensitive findings out of public issues. If a change crosses trust boundaries or alters public APIs or defaults, dispatch a threat-model review and review the inventory against the deployment.
3. After the workflow lands on `main`, use a representative public PR with a harmless in-scope change. Confirm the automatic provider-free job emits a coverage result, then dispatch both modes explicitly:

   ```sh
   gh workflow run adversarial-security-review.yml -R phoenixuprising/hestia --ref main -f mode=pr -f pr_number=<PR>
   gh workflow run adversarial-security-review.yml -R phoenixuprising/hestia --ref main -f mode=threat-model
   ```

   Substitute the PR number without angle brackets. Inspect the run summaries for revision, scope, and either findings or an explicit no-findings result. Record the run links and any limitations. Manual dispatch invokes provider review and may incur charges; it requires the environment secret already configured for `main`. Successful hosted provider execution has not yet been verified; local tests use mocked network responses. Disable this workflow to stop automatic and manually dispatched provider usage; the existing PR review workflow remains unchanged.

## Troubleshooting

- **Startup failure:** Open the run’s **Annotations** section. Both the [adversarial review](https://github.com/phoenixuprising/hestia/actions/runs/48496582716) and the [existing advisory review](https://github.com/phoenixuprising/hestia/actions/runs/48496580493) were blocked before any job started because [GitHub restricts `pull_request_target` on public repositories by default](https://gh.io/securely-using-pull_request_target#default-policy-for-pull_request_target). A `startup_failure` has no job logs. This workflow does not change repository policy.
- **Failure after a job starts:** See the step summary or the runner’s stderr. The review reports only fixed failure categories, with a numeric HTTP status for provider rejections. It never logs response bodies, exception messages, headers, or source content.
