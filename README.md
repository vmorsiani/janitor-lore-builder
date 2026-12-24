# lore-builder

Manage a [JanitorAI](https://janitorai.com) lorebook as a folder of Markdown cards instead of one flat JSON file, with a local web editor.

- One readable file per entry, sorted by type: characters, areas and their places, items, factions...
- An editor with a card tree, live checks and a simulator that shows which entries a message triggers
- Import and export of the JanitorAI JSON, keeping entry ids
- No database and no account: it reads and writes your files, and only listens on your own machine

This is an unofficial tool, not affiliated with JanitorAI.

## Download

No installation needed: get the zip for your system from the [latest release](https://github.com/vmorsiani/janitor-lore-builder/releases/latest), extract it, and follow `START-HERE.txt`. In short: double-click `start.bat` (Windows) or `start.command` (Mac), and the editor opens in your browser.

Windows and macOS warn about it the first time, because the zips are not signed. `START-HERE.txt` explains what to click. Your worlds are kept in their own folders, so updating the tool does not touch them.

## Quick start for developers

Requires Node.js 22 or later.

    npm install          # also compiles the tool
    npm run demo         # opens the demo world in the browser

Or start without a world, and create or open one in the page:

    npx lore start

The same tool from the command line:

    npx lore check  ~/my-world                    # consistency checks
    npx lore build  ~/my-world                    # cards -> dist/lorebook.json
    npx lore sim    ~/my-world "a message"        # which entries trigger, and why
    npx lore import ~/my-world export.json        # JanitorAI JSON -> cards

## The editor

The first time, choose **Create new world** or **Open existing world**. Later, the last world opens by itself. The menu under the world's name, at the top left, has everything else: new and recent worlds, a full check, the settings, import and copy.

To start from an existing lorebook, create a world, then use **Import JSON**: paste the JSON from JanitorAI's `<>` view, or load a file. Each card goes to the section of its tag. Locations and cards without a tag arrive in the inbox, at the bottom of the tree, because the tool cannot tell an area from a place. Drag each one to **Locations** (it becomes an area), to an area (it becomes one of its places) or to another section. The **Folder** field of a card does the same. Do the areas first. Texts and ids are not changed, except that an area gets an automatic list of its places at the end, `{{pois}}`, as soon as it has one. If its text already listed them by hand, remove that part.

The tree goes from the world to its sections, one for each type of card. **Characters** and **Locations** are always there, and Locations has the areas, then their places. The + of the world adds another section, such as Items or Factions, and an import adds the ones it needs. An empty section can be removed. The other + buttons add a card, and the arrow of an area closes it. Drag a card to another area to move it. An area without places can be dragged elsewhere too. `Ctrl+S` saves the open card. The checks and the simulator use your unsaved text.

**Drafts** are cards you are not ready to publish. They are exported with `enabled: false`, so nothing is missing from the JSON but they never trigger. Create one with the +, or drag a card there. To publish it, drag it to a section or to an area, change its **Folder**, or turn it on, which sends it to the inbox. It is always enabled once it leaves the drafts. If a draft was enabled on JanitorAI, the next import asks whether to publish it. The inbox is only for sorting, its cards are exported like the others.

The **Enabled** switch of a card turns it off without moving it, to try things out: it is greyed out, exported with `enabled: false`, and leaves the list of its area or world. An area that is off turns off its places too, but they keep their own switch: when the area comes back on, the places you had turned off yourself stay off. If a card was turned on or off on JanitorAI, the next import does the same here, or asks if you had also changed it.

Files may change on disk while the editor is open: the page follows, and asks what to do if you were editing the same card. **Remove** asks what to do with the places of an area: remove them too, or move them to the inbox. Removed cards go to the **Trash can**, at the bottom left, where you can restore them or empty it for good. On disk, it is `.trash/` in the world's folder, and it is never exported.

**Copy JSON** builds the export and copies it, ready to paste in JanitorAI's `<>` view.

## A world on disk

    my-world/
      world.yaml                            name and settings; makes the folder a world
      world/                                the cards, the only source
        _index.md                           the world itself (optional)
        characters/*.md
        items/*.md, factions/*.md...        the other sections
        areas/<name>/_index.md              an area
        areas/<name>/poi/*.md               its places (POI)
        _inbox/*.md                         imported, to be sorted
        _drafts/*.md                        exported as disabled
      dist/lorebook.json                    the generated export
      dist/ids.json                         the known ids
      dist/sync.json                        what was exchanged with JanitorAI, to merge online edits

See [demo/](demo) for a complete example. Keep your own worlds outside this repository.

## Cards

One Markdown file is one entry: a YAML header, then the text sent to the model.

| Field | Role |
|---|---|
| `name`, `keys` | name and trigger words |
| `summary` | POI or area: its short description in the list of its area or world |
| `rank` | POI or area: its position in that list |
| `order` | position in the lorebook (becomes `priority` and `insertion_order`); without it, last |
| `secondary` + `logic` | secondary keys: `and_any`, `not_any`, `and_all`, `not_all` |
| `tags` | implied by the folder, only needed when different |
| `id` | assigned by JanitorAI and added by `import`; never write or change it |

Other JanitorAI fields (`probability`, `constant`, `enabled`, `activationScript`...) can be added as they are when they differ from the default.

Nothing from JanitorAI is lost on the way. Scripts, inclusion groups and extensions are kept in the card and exported unchanged. Fields that this tool does not know go under `janitor:` in the card and are exported exactly as they came. The editor shows them under **Advanced**.

- In an area's `_index.md`, `{{pois}}` is replaced with the list of its enabled POIs, with their `summary` if they have one. An area with POIs always has it: the editor and `import` add it at the end of the text when it is missing.
- In the world's `_index.md`, `{{areas}}` is replaced with the list of areas, with their `summary` if they have one.
- A POI **without a text** is only a line in that list. **With a text and `keys`**, it is also an entry.

## Sections and tags

A section is a folder of `world/`, and it stands for a JanitorAI tag: moving a card to another section changes its tag. A card can have several tags. The first one gives its section, the others are kept and exported as they are. "Important" and "Secret" only count when there is no other tag. Areas and places stay where they are, whatever their tags.

A tag that this tool does not know gets its own section. Only the spelling of the tags `character` and `location` was checked in a real export. The others are assumed to be the names in JanitorAI's menu, in lower case; if your cards have another spelling, it is kept.

## Ids

JanitorAI recognizes an entry by its `id`. `import` and `build` therefore record the known ids in `dist/ids.json`.

- `check` and `build` fail if an id was changed, erased or is gone.
- `import` refuses a JSON with missing or duplicate ids, and stops if a local id was changed. Nothing is written in that case.
- For an intended deletion: `lore build <world> --accept-ids`, or accept it in the editor.

A new card has no id, which does not block the build:

1. Build, then upload the JSON to JanitorAI, which assigns the ids.
2. Download the JSON again and import it: each id is linked to its card, by name and then by text.

If JanitorAI changed a known id, the import stops; `import --accept-ids` accepts the new ones.

## Editing on JanitorAI too

You can upload the export, change entries on JanitorAI (scripts, for example), then import the JSON again: the cards are updated in place, wherever they are.

- Only the fields changed online are updated. What you changed here in the meantime is kept.
- If the same field changed on both sides, the editor shows both versions and asks. On the command line, use `--keep local` or `--keep online`. A text that you do not keep goes to the trash can.
- `{{pois}}` and `{{areas}}` stay in place, unless the generated list itself was edited online: you are asked then too.
- If an entry's card is in the trash can, you are asked whether to restore it (on the command line, `--skip-trashed` leaves it there).
- Entries created online go to the section of their tag, or to `world/_inbox` for locations and entries without a tag. `import` never deletes a card, it only reports the ones missing online.

This relies on `dist/sync.json`. Without it, any difference is asked for, because nothing tells which side changed.

## Limits

Tokens are estimated (4 characters = 1 token). The simulator imitates JanitorAI without guaranteeing the same behavior: it does not run scripts, treats a key as plain text even if it is a regular expression, and ignores scan depth, `minMessages`, `probability` and the token budget.

## Development

TypeScript without a framework or a bundler. `src/core` holds the logic shared by the CLI (`src/cli.ts`) and the local server (`src/server.ts`); `src/web/app.ts` is the page.

    npm test

`npm run package` builds the ready-to-run zips in `release/`. To publish a new version:

    npm version minor        # or patch; updates package.json, commits and tags
    git push --follow-tags

GitHub Actions then builds the zips, starts them on Windows, macOS (Apple silicon) and Linux, and publishes the release if everything works.

## License

[Beerware](LICENSE): do whatever you want with it, and if we meet some day, you can buy me a beer. 🍺
