# Contributing

Thanks for helping. This is a small project with one maintainer, so focused changes are the easiest to review.

## Reporting a bug

Open an issue and include your operating system, Node version, the exact command you ran and its output. For `detect`, `report` or `scan`, say which repository it ran against, if it is public.

## Suggesting a change

For anything bigger than a small fix, open an issue first so we can agree on the approach before you write code. Changes to what flake-warden may do on its own (the levels in `.flaky/config.yml`, the guardrails in [docs/design.md](docs/design.md)) always start with an issue.

## Pull requests

1. Fork the repository and branch from `main`.
2. Keep the pull request to one change, and add or update tests.
3. Run the checks:

```sh
npm ci
npm run typecheck
npm test
npm run check:demo
```

This needs Node 24 or later. Don't run `npm run eval` for a pull request: it calls Claude Code and costs money.

4. Write each commit subject as `type(scope): summary`, at most 72 characters, for example `fix(scan): retry a dropped connection`. The types are `feat`, `fix`, `docs`, `test`, `refactor`, `perf`, `style`, `build`, `ci`, `chore` and `revert`. The scope is optional and names the command or area, such as `detect`, `scan` or `site`. CI checks every subject in the pull request; run `npm run check:commits` to check yours first.

5. Say in the pull request what changed and why.

By contributing, you agree that your work is released under this repository's license (MIT, see [LICENSE](LICENSE)).

## Security

Please don't open a public issue for a security problem. Report it privately: on this repository's **Security** tab, choose **Report a vulnerability**, and say how to reproduce it.

## Code of conduct

This project follows the [Code of Conduct](CODE_OF_CONDUCT.md).
