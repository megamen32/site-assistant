# Contributing to Site Assistant

Fork the project, create a branch, and open a pull request describing the user-visible change. Include a regression test for behavior changes. Use synthetic data for examples and tests.

Run `npm ci`, `cargo build --locked`, `cargo test --locked`, and `npm run check` with Node.js 24, stable Rust and Chrome. See [setup](docs/setup.md) for the live demo test. Keep decisions pure, isolate DOM, storage and network effects, and use strict TypeScript for widget code. Aim for 400 lines per source file; the maximum is 600.

## Contribution terms

You keep ownership of your work. We welcome noncommercial forks under the [project license](LICENSE). A fork alone grants the maintainer no additional rights to your changes.

For changes submitted for inclusion, we need permission to ship them in both noncommercial and commercial versions of Site Assistant. If you have authority to do so and agree, include the following statement in the pull request:

> I have the right to submit this contribution. I grant the owner of megamen32/site-assistant a perpetual, worldwide, non-exclusive, royalty-free, irrevocable license to use, reproduce, modify, distribute, sublicense and relicense my contribution as part of Site Assistant and its derivatives, including commercially.

Identify any third-party code and its license separately. Maintainers: verify the statement and third-party notices before merging. If the terms do not work for you, issue reports and suggestions are still welcome.
