# ADR 8: no-git-sync

Status: accepted for the development implementation.

Expose NotConfigured now. Do not imply a Git provider interface implements authorization, conflict resolution or remote synchronization.

Test the provider status and check both native layouts before release. A saved note indicates a local write. Remote synchronization remains on the [roadmap](../ROADMAP.md).
