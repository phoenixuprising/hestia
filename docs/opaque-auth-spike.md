# OPAQUE compatibility spike (partial)

Isolated compatibility evidence only; not an authentication implementation or security approval. Synthetic identifiers and credentials only; no production wiring or real secrets.

## Reproduction

From the repository root with Node 24+ and Ruby available:

```sh
npm --prefix spikes/opaque-auth ci
npm --prefix spikes/opaque-auth test
```

The isolated package is pinned to `@serenity-kit/opaque` 1.1.0 and awaits `opaque.ready`. The `private-helper.check.mjs` adds a disposable Unix socket helper and real Ruby `UNIXSocket` JSON-line client probe. The tests use `.check.mjs` filenames so root-level Node test discovery cannot mistake spike tests for project tests; the spike script explicitly runs both `private-helper.check.mjs` and `protocol.check.mjs`. Ruby is selected from `RUBY` when set, otherwise `PATH`; subprocess, socket, and test execution have bounded timeouts. The probe tests protocol registration/login frames, one-shot attempt state, reopening the in-process listener from synthetic persisted setup/record, wrong-setup behavior, and synthetic WebCrypto payload unlock using the fresh login export key.

## Evidence/status

All three spike tests pass with Node 24.13.0 and Ruby 4.0.7. The successful helper response is asserted to be exactly `{ status: 'authenticated' }`; denied, wrong-phase, and replay responses are asserted to be exactly `{ status: 'rejected' }`. The harness is a small synthetic protocol probe, not a security audit. Listener reopening is an in-process test fixture restart, not process-crash or production-service restart evidence.

## Explicitly deferred and release gate

Chromium execution, Vite production build, and strict CSP compatibility (including whether `wasm-unsafe-eval` is needed) are explicitly deferred. They are a release gate: do not ship or enable a production flow until real-browser/CSP checks are completed and reviewed. Outstanding production work includes threat modeling and security review, production helper/socket isolation and permissions, robust bounded framing/timeouts, persistence/rotation/recovery design, operational monitoring, and integration with actual product flows. No CSP relaxation is proposed here.
