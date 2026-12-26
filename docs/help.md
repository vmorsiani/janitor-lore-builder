---
title: Something doesn't work?
description: Answers to the usual problems
---

# Something doesn't work?

## Lore Builder does not start

- **Did you extract the whole zip?** It does not work from inside it.
- **Did Windows or macOS block it?** See [Install and start](install.md#3-start-it).
- **Is it the right zip?** On a Mac, there is one for Apple chips and one for Intel.

## The page does not open, or stopped working

Look for the small window of Lore Builder. It must stay open while you work.

- If it is closed, start Lore Builder again, then reload the page.
- If it is open, use the address it shows, usually <http://localhost:4545>.

## The import says that the JSON is incomplete

Some of the text was not copied. On JanitorAI, click in the `<>` view, press `Ctrl+A` to select everything (`Cmd+A` on a Mac), and copy again.

## A card never comes up in the chat

Type the same message in the **Simulator**, on the right.

- **The card is not listed:** its keys are not in the message. Add the words that people really use, in the language of the chat.
- **The card is blocked:** its secondary keys stop it. Look at **With secondary keys, trigger only if**.
- **The card is listed:** the lorebook on JanitorAI may be older than yours. [Export it again](janitorai.md#send-it-to-janitorai), and save it there. On JanitorAI and in SillyTavern, other settings also count, such as the space left for the lorebook.

Also check that the card is not in **Drafts** and that it is **Enabled**.

## A card comes up all the time

One of its keys is too common. Use a more precise one: *harbor inn* rather than *inn*. You can list the words to avoid in **World settings…**, in the menu at the top left: the checks then warn you.

## I lost a card, or a text

1. Look in the **Trash can**, at the bottom left.
2. If it is not there, look at **Restore backup…**, in the menu at the top left. The world as it is now is backed up first, so you can come back.
3. A whole world that you deleted is in **Deleted worlds…**, in the same menu.

## My world is empty in SillyTavern

You took the file for JanitorAI. See [Use it in SillyTavern](sillytavern.md#the-world).

## Write with AI fails

- **Refused the key:** copy it again, without a space, or create another one.
- **No credit, or too many requests:** look at your account at the provider, or choose another model.
- **The text is in the wrong language:** choose the **Language** in the window. Some small models follow it badly: try another one.

[Write with AI](ai.md) explains how to set it up.

## Where are my worlds?

In a folder of your computer, normally `world-builder` in your home folder. The start screen shows the folder of each one. They are not in the folder of Lore Builder, so you can delete that one when you update.

## It is something else

[Open an issue](https://github.com/vmorsiani/lore-builder/issues) on GitHub, which needs a free account. Say:

- your version, at the top right of the page,
- your system: Windows, Mac or Linux,
- what you did, and what happened. A screenshot helps.

Everyone can read it: hide what must stay private in your world, and never show your API key.
