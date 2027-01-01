# ADR 7: plugin-trust

Status: accepted for the development implementation.

Expose capability adapters and native packaged-plugin allowlists. Same-realm JavaScript is trusted; remote arbitrary plugin execution is not supported.

Check permission denial and cleanup in automated tests. On native builds verify the [reviewed plugin](../PLUGIN-SDK.md) can use only its allowed bridge methods and loses access when disabled.
