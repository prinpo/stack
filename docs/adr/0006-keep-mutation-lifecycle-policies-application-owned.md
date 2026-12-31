# Keep mutation lifecycle policies application-owned

Native TanStack Query `MutationCache` callbacks handle shared behavior. Reusable mutation options and application-defined `meta` cover individual mutations, including Eden's. Applications choose notifications, translations, logging and recovery actions. Stack provides a headless [structured error](0007-declare-structured-failures-through-route-return-types.md) guard.
