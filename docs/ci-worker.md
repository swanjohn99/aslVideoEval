# Mac feasibility decision (#649)

Keep hosted execution. The historical #642 sample has a retry but gives no sustained demand, Mac uptime, power cost or maintenance data. No Mac connection, installation, listener, credentials or candidate execution is part of this pilot.

Run `node --test tests/ci-worker.test.js` for an offline FIFO simulation. Only a trusted harness supplies authentication, ref lookup and simulated observations. Identical authorized requests share work. Queued work expires at dispatch and results expire on return. The simulation has no process isolation and cannot terminate a hung callback. Never pass it candidate code. Restart discards all pending observations. Every response requires hosted validation.

A future connector would submit a PR reference to a protected GitHub controller. That controller must authenticate the requester, derive both SHAs and the #641 plan from the trusted base and dispatch only approved jobs. Use one disposable Linux VM per job with bounded CPU, RAM, disk and lifetime under #643 limits. Deny host mounts, credentials, network and shared writable caches. Supply a read-only dependency image and synthetic data. Destroy the VM on interruption. Keep #644 verification and signing outside it.

Apple Silicon Linux ARM differs from hosted x64 Linux for native packages, browsers and timing. Keep all required checks hosted pending independently proven parity and separate owner approval. Before reconsidering, compare queue and wall p95, runner minutes, energy, patching time, failure rate and offline fallback across matched #642 samples. Disable the controller to return to hosted-only operation.
