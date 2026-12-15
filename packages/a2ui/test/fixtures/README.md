# Vendored A2UI examples

Copied unchanged from the official A2UI repository,
https://github.com/a2ui-project/a2ui (formerly google/A2UI), at commit
`02da109ace10e40f8914c24580cc5dfa54a631f1` (main, 2026-12-15). License:
Apache-2.0 (https://github.com/a2ui-project/a2ui/blob/main/LICENSE). Each file
was compared byte for byte with the upstream file at that commit.

| File | Upstream path |
|---|---|
| `v1_0-recipe-card.json` | `catalogs/basic/v1/examples/recipe-card.json` |
| `v1_0-scaffold-incremental.json` | `catalogs/basic/v1/examples/scaffold-incremental.json` |
| `v1_0-modal.json` | `catalogs/basic/v1/examples/modal.json` |
| `v1_0-flight-status.json` | `catalogs/basic/v1/examples/flight-status.json` |
| `v1_0-child-list-template.json` | `catalogs/basic/v1/examples/child-list-template.json` |
| `v1_0-contact-form.jsonl` | `specification/v1_0/test/cases/contact_form_example.jsonl` |
| `v0_9-contact-form.jsonl` | `specification/v0_9/test/cases/contact_form_example.jsonl` |
| `v0_8-track-list.json` | `specification/v0_8/json/catalogs/basic/examples/track-list.json` |

To refresh: download the same paths at a newer commit, update the commit
above, and run `bun test packages/a2ui`.
