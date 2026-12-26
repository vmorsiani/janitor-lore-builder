# Roadmap

## Done
- TypeScript core shared by the CLI and the web editor, with the world folder passed as an argument.
- Demo world, also used by the tests.
- Local web editor: card tree with drag and drop, card editor, live checks and simulator, JSON import and copy.
- Ready-to-run zips for Windows, macOS and Linux, built by GitHub Actions on each release.
- Create, open, check and set up worlds from the page, without the command line.
- A real tree: any card can contain cards of any type, at any depth.
- Back up and restore a world from the menu.
- Import merges edits made on JanitorAI with local ones, field by field, and asks when both changed.
- Export to SillyTavern, as a World Info file.
- Bots: the characters one chats with, next to the world, with a character file for SillyTavern.
- Open the editor from another device, with a whitelist in `config.yaml`.
- Sections to fill in for characters and locations.
- Publish a world to a git repo, and get one from a public repo on GitHub.

## Next
- Choose card by card when a world changed both here and in its git repo.
- Import from SillyTavern, if the export proves useful.
- Publish to npm, so that `npx` works without cloning.

## Later
- Relations between cards, across the tree.
- Card generation and contradiction search through an LLM provider.

## Assumptions about JanitorAI
- Verified: an entry without an id gets one on upload, and existing ids are kept.
- To verify: `selectiveLogic` 0 to 3 follows the SillyTavern convention (and_any, not_all, not_any, and_all).
- To verify: `priority` and `insertion_order` follow the position in the list (n and n × 100).
