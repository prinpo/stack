# Stack owns its library dependencies

Stack pins integrated libraries as regular dependencies, tests upgrades together and delivers fixes through Stack releases. Applications use Stack's public exports. This keeps versions consistent at the cost of installing dependencies for unused Blocks. Overrides leave the tested set.

React and React DOM stay optional peers so UI applications share one instance and backend-only apps can omit them.
