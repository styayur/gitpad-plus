# ADR 1: native-shell

Status: accepted for the development implementation.

Use MAUI 10 and Windows WinUI 3 with shared portable services; platform runtime evidence remains mandatory.

MAUI 10 was the original choice. [Foundation builds](../BUILDING.md) now use MAUI 11. Run portable tests for shared services and [native acceptance](../TESTING.md) for the actual Windows and Android packages before release.
