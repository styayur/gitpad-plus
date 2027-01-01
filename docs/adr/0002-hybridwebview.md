# ADR 2: hybridwebview

Status: accepted for the development implementation.

Ship local Vite resources inside HybridWebView; use versioned allowlisted JSON RPC, not arbitrary native method invocation.

Test the RPC contract in the browser harness. Before release, repeat the [native checks](../TESTING.md) on packaged resources with the real bridge and verify that unknown methods are rejected.
