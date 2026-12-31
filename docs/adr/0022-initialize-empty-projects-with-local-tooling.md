# Initialize projects with local tooling

`bunx @prinpo/stack init` installs the running Stack version, even for prereleases, with tested local tooling. Projects own their generated configuration, hooks and documentation pointers. Linux is tested. Avoid platform checks that reject other systems up front.

Vite+ lacks a public editor-only generator. Maintain [reviewed copies](../agents/initializer.md) of Zed and VS Code settings and leave existing projects untouched. [Frontend routing](0029-initialize-projects-with-a-tanstack-router-frontend.md) and [app choices](0030-keep-workspace-applications-independent.md) supersede the original empty-project scope.
