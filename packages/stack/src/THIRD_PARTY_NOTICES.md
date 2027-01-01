# Third-party notices

## Vite+ editor settings

The initializer's Zed and VS Code settings in `cli/init/editors/` are adapted from Vite+ 1.2.0's `packages/cli/src/utils/editor.ts`, copyright 2026-present VoidZero Inc., under the MIT license. The settings were reviewed against Vite+ 1.12.0. The complete notice is included at [cli/init/editors/LICENSE](cli/init/editors/LICENSE). Stack leaves lint policy in the application's Vite+ configuration and does not set VS Code's script runner to a global executable. These files are maintained by Stack; Vite+ does not endorse this adaptation.

## eden-tanstack-react-query

The Eden Query connector in `eden-query/` is adapted from [eden-tanstack-react-query](https://github.com/xkelxmc/eden-tanstack-query) by **Ilya Zhidkov and contributors**.

- Copyright 2025 Ilya Zhidkov.
- License: Apache License, Version 2.0. The complete upstream license is included at [eden-query/LICENSE](eden-query/LICENSE).
- Baseline version, commit, Stack modifications, and source mapping are recorded in [eden-query/README.md](eden-query/README.md); modified files carry one-line modification notices.

The upstream authors created the original connector implementation, type inference, query-key conventions, and tests. Prinpo Stack maintains an adapted copy. The original project does not endorse or maintain Stack's modifications.

Stack-authored code is MIT-licensed; incorporated upstream material retains the license identified above. Dependencies retain their respective licenses distributed with their packages.
