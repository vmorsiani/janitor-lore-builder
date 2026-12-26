---
title: Technical reference
description: The files of a world, the fields of a card, the settings and the command line
---

# Technical reference

You do not need this page to use Lore Builder. It describes the files, for those who edit them by hand, keep them in git or use the command line.

{% raw %}
## A world on disk

    my-world/
      world.yaml                            name and settings; makes the folder a world
      world/                                the cards, the only source
        _index.md                           the world itself (optional)
        characters/*.md                     one folder for each section
        locations/harbor.md                 a card...
        locations/harbor/*.md               ...and the cards inside it, which can have their own folder too
        items/*.md, factions/*.md...        the other sections
        _inbox/*.md                         imported, to be sorted
        _drafts/*.md                        exported as disabled
      bots/*.yaml                           the bots, one file each, and a .png of the same name for their image
      dist/lorebook.json                    the generated export for JanitorAI
      dist/sillytavern/*.json               the one for SillyTavern
      dist/ids.json                         the known ids
      dist/sync.json                        what was exchanged with JanitorAI, to merge online edits
      .backup/<date and time>/              the backups

See [demo](https://github.com/vmorsiani/lore-builder/tree/main/demo) for a complete example.

## Cards

One Markdown file is one entry: a YAML header, then the text sent to the model.

| Field | Role |
|---|---|
| `name`, `keys` | name and trigger words |
| `summary` | its short description in the list of the card that contains it (directly in a section, of the world) |
| `rank` | its position in that list |
| `order` | position in the lorebook (becomes `priority` and `insertion_order`); without it, last |
| `secondary` + `logic` | secondary keys: `and_any`, `not_any`, `and_all`, `not_all` |
| `tags` | the first one is its type; implied by the section folder at any depth, only needed when different |
| `bots` | the files of the bots about the same character; not exported |
| `id` | assigned by JanitorAI and added by `import`; never write or change it |

Other JanitorAI fields (`probability`, `constant`, `enabled`, `activationScript`...) can be added as they are when they differ from the default.

No setting of an entry is lost on the way. Scripts, inclusion groups and extensions are kept in the card and exported unchanged. Fields that this tool does not know go under `janitor:` in the card and are exported exactly as they came. The editor shows them under **Advanced**. Only an entry with an empty text is left out of the export.

### Sections of a character or a location

A blank page is a hard start. In a character or a location, **Insert sections** under the text adds headings to fill in, without changing what is already written:

- a character: Identity, Appearance, Voice & behavior, Ties
- a location: Overview, Atmosphere, People, What happens here

They are ordinary Markdown headings (`## Identity`), and nothing makes you use them. One that you leave empty is not exported, and the editor reminds you what it is for.

### Cards that mention each other

Write the name of another card in a text, and the editor links them: **Mentions** and **Mentioned by**, under the text, open the other card. There is nothing to fill in, and nothing changes in the files or in the export. A nickname counts if it is one of the keys. The words too common to be a key are left out, and a key of one word only counts with a capital in the middle of a sentence.

When you rename a card, the editor shows where the former name still is in the other texts, and replaces it where you want.

### The list of what is inside

`{{children}}` is replaced with the enabled cards directly inside the card, with their `summary` if they have one, under the name of their type:

    Characters:
    - Ines Corran: Bookkeeper of the guild, who forgets nothing
    Locations:
    - Ticket booth: Painted hut at the end of the quay, open at dawn and at dusk

To choose what goes where, `{{children:character}}` lists only the characters, `{{children:location}}` only the locations, and so on with any type. A text can have several lists. In the editor, the **?** above the text explains them, and **Insert a list** under it writes them for you. The checks warn about a type that does not exist.

When a list has a single type, a line written just above it is used as the heading instead. In the card of the world, `{{children}}` lists all the cards directly in the sections, which can be long: a new world starts with `{{children:location}}`.

A card with cards inside always has a list: the editor and `import` add `{{children}}` at the end of the text, or before these sections, when there is none of either form. A card **without a text** is only a line in that list. **With a text and `keys`**, it is also an entry.

## Sections and tags

A section is a folder of `world/`, and it stands for a JanitorAI tag: moving a card to another section changes its tag, and changing its tag moves it. A card can have several tags. The first one is its type, the others are kept and exported as they are. "Important" and "Secret" only count when there is no other tag. A card inside another one stays there, whatever its tags.

A tag that this tool does not know gets its own section. Only the spelling of the tags `character` and `location` was checked in a real export. The others are assumed to be the names in JanitorAI's menu, in lower case; if your cards have another spelling, it is kept.

## Ids

JanitorAI recognizes an entry by its `id`. `import` and `build` therefore record the known ids in `dist/ids.json`.

- `check` and `build` fail if an id was changed, erased or is gone.
- `import` refuses a JSON with missing or duplicate ids, and stops if a local id was changed. Nothing is written in that case.
- For an intended deletion: in the **Checks** of the editor, choose **Yes, I deleted it**, or **Restore the card** if it is still in the trash can. From the command line, `lore build <world> --accept-ids` accepts all of them.

A new card has no id, which does not block the build:

1. Build, then upload the JSON to JanitorAI, which assigns the ids.
2. Download the JSON again and import it: each id is linked to its card, by name and then by text.

If JanitorAI changed a known id, the import stops; `import --accept-ids` accepts the new ones.

## Editing on JanitorAI too

You can upload the export, change entries on JanitorAI (scripts, for example), then import the JSON again: the cards are updated in place, wherever they are in the tree.

- Only the fields changed online are updated. What you changed here in the meantime is kept.
- If the same field changed on both sides, the editor shows both versions and asks. On the command line, use `--keep local` or `--keep online`. A text that you do not keep goes to the trash can.
- The card that comes with a new world is not asked about as long as you have not edited it: it takes what JanitorAI has. If that entry has no text there, the card keeps its own, because a card without a text is not exported.
- `{{children}}` and the lists of one type stay in place, unless the generated list itself was edited online: you are asked then too.
- If an entry's card is in the trash can, you are asked whether to restore it (on the command line, `--skip-trashed` leaves it there).
- Entries created online go to the section of their tag, or to `world/_inbox` without a tag. `import` never deletes a card, it only reports the ones missing online.

This relies on `dist/sync.json`. Without it, any difference is asked for, because nothing tells which side changed.

## Worlds from an earlier version

The first worlds used to have areas (`areas/<name>/_index.md`) with places (`poi/*.md`), and the lists `{{areas}}` and `{{pois}}`. They are converted the first time they are opened: areas and places become ordinary locations, still inside each other, and the lists become `{{children}}`, or `{{children:location}}` in the card of the world. Ids and settings do not change. A copy of the world as it was is kept in its `.backup/` folder, with the other backups. `layout` in `world.yaml` tells that it is done.

## What the exports leave out

- Activation scripts and placement have no equivalent in SillyTavern. The editor lists the cards concerned.
- In the export to SillyTavern, an option lets the text of a card trigger other cards. A card with a list can then bring everything in it.
- In the export of a bot, **Leave out this bot's own card** is on by default when the world has a card about the same character: the description of the bot already says who they are. This lorebook is then named after the bot, so that SillyTavern does not replace the whole world with it.
- **Character's Note** is `character_note` in the file of a bot. SillyTavern repeats it near the latest messages at every reply. **Recommended persona** is `recommended_persona`: it goes to the end of the Creator's Notes, which the model does not get.

## Settings of the tool

They are in the folder `.lore-builder` of your home folder, which is hidden on most systems. **Open folder** in the settings shows it.

- `config.yaml`: the limit of tokens, the network and the git repo. You can edit it by hand, and start Lore Builder again.
- `ai.json`: the provider, the model and the API key, readable. Keep it to yourself.
- `recent.json`, `git.json` and `repos/`: the worlds opened lately, and what was published where.

Until version 0.2, `config.yaml` was next to the start script. If you changed it, copy it next to the new one before you start it: Lore Builder brings it over, once.

### Network

    listen: true
    whitelist:
      - 192.168.1.20
      - 192.168.1.0/24

`whitelist` takes addresses and ranges. `address` and `port` say where to listen. Only the computer that runs Lore Builder can change the settings, and publish.

### Tunnels

Through a tunnel such as Cloudflare Tunnel, every visitor looks like the computer that runs the tunnel, so the whitelist stops nobody. Without a login, for example with Cloudflare Access, anyone could change or delete your worlds. Set up the login first, then add the name of the tunnel under `hosts`: other names are refused. If the tunnel runs on the same computer, `listen` can stay `false`.

## Command line

The same tool, without the page. `<world>` is the folder that contains `world.yaml`.

    npx lore start  [<world>] [--port 4545] [--no-open]   # opens the editor
    npx lore check  <world>                       # consistency checks
    npx lore build  <world>                       # cards -> dist/lorebook.json
    npx lore build  <world> --for sillytavern     # cards -> dist/sillytavern/
    npx lore sim    <world> "a message"           # which entries trigger, and why
    npx lore import <world> export.json           # JanitorAI JSON -> cards

## Limits

The checks warn when a card is longer than 400 tokens. **Settings… > Cards** changes this limit for all the worlds, and **World settings…** for one of them (`max_tokens`, in `config.yaml` and in `world.yaml`).

Tokens are estimated (4 characters = 1 token), always on the text as the model gets it, with its lists. The simulator imitates JanitorAI without guaranteeing the same behavior: it does not run scripts, treats a key as plain text even if it is a regular expression, and ignores scan depth, `minMessages`, `probability` and the token budget.
{% endraw %}
