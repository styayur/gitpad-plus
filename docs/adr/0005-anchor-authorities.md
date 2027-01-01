# ADR 5: anchor-authorities

Status: accepted for the development implementation.

Markdown and W3C metadata are durable authority. Yjs positions require continuous session identity. Text Fragments only express quote/context.

Test duplicate quotes, changed context and a fresh session. During [native acceptance](../TESTING.md), verify that an ambiguous [selection link](../LINK-PROTOCOL.md) prompts repair instead of silently choosing a range.
