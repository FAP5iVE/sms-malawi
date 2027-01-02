# Student 360: what is left

Student 360 (SIS-0 to SIS-7) is built and on `main`. The one-off "Fix missing placements" button was removed on purpose
(commit `1e28aaa`). This list holds the open items in the implementation log, "Still open". Code **SIS**. No other plan waits for these.

## Checks before release (no new code expected)

- [ ] Apply the migrations and run the integration suite on a Neon branch of the real database.
- [ ] Confirm no student has two primary guardians there.
- [ ] Open every Student 360 screen in a browser for each role (none has been opened yet): students, applications, cases, guardians, data checks, retention, parent portal. Fix what is broken; a fix stays inside files [OWNERSHIP](../parallel-delivery/OWNERSHIP.md) gives SIS.

## Handled elsewhere

- The privacy notice placeholder "[School's full legal name]": production hardening P0-6.
