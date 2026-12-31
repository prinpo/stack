# Manage development Compose through Stack dev

With root `docker-compose.dev.yml`, `stack dev` manages the whole Compose project by default. Otherwise skip Docker. Check prerequisites, lock the project against overlapping sessions and wait for Compose readiness (120 seconds) before starting application processes. Keep services running across app restarts.

Stop app processes first, then stop all managed services, including pre-existing ones, preserving containers and data. Attempt bounded cleanup even after partial startup, once launch begins. Report cleanup errors without masking an earlier failure or signal. [Lifecycle overrides](0028-allow-explicit-stack-lifecycle-configuration.md) support shared infrastructure.
