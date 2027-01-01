## What and why

<!-- What changes for the user, and why. -->

## Ownership and regression risk

<!-- Which module or domain owns the change? Which other consumers could it affect?
For async work, what happens on switch, reconnect, cancellation or shutdown?
Name the regression test and any paths you could not verify with mocks. -->

## Checks

- [ ] `npm run typecheck`, `npm test`, `npm run lint`, `npm run check:boundaries` pass
- [ ] Behaviour changes and fixes come with a test

<!--
Open pull requests against `beta`. Merging there releases the next beta. Only `beta` itself (or `hotfix/...`) goes
into `main`, which releases the official version. To release another version, write it on its own line:
Version: 0.2.0
-->
