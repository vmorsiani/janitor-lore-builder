---
title: Make your first world
description: Create a world, write cards, and see which ones a message triggers
---

# Make your first world

To look around first, choose **Explore the demo world** on the start screen. You get your own copy of Saltmere, a small foggy island, so try anything. This guide uses it for its pictures.

## Create it

Choose **Create new world**, give it a name, and click **Create**. Lore Builder makes a folder for it, in `world-builder` in your home folder. You can choose another place.

![The window to create a world, with its name and its folder](images/new-world.png)

If you already have a lorebook on JanitorAI, create a world all the same, then [bring your lorebook in](janitorai.md#bring-your-lorebook-in).

## Write a card

A card is one person, one place, one thing. On the left, click the **+** next to **Characters** or **Locations**, and give it a name.

![A card open in the editor, with its name, its keys and its text](images/card.png)

What matters most:

- **Keys that trigger the entry**: the words that call this card. When one of them comes up in the chat, the AI gets the text. For Bram Tillery the ferryman, *Bram* and *ferryman* are good keys. Avoid everyday words such as *boat*, or the card will come up all the time.
- **Text sent to the model**: what the AI learns. Write short facts, not a story. **Insert sections** under it adds headings to fill in, such as Appearance or Atmosphere, so that you do not start from a blank page.
- **Short description**: a few words shown in the list of the place that contains this card.

Click **Save**, or press `Ctrl+S`. A card is not saved by itself.

## Put cards inside each other

Drag a card onto another one to put it inside: the inn into the harbor, the captain into the guild. The **+** of a card adds a new one directly inside it. To take a card out, drag it onto the name of a section, such as **Locations**.

A card that contains others lists them by itself, in its text, where it says {% raw %}`{{children}}`{% endraw %}. Leave that word there. Under the text, **Text as the model gets it** shows the result.

The tree is there to help you. JanitorAI still gets a simple list, where the keys decide what comes up.

## See what works

Type a message in the **Simulator**, on the right, as if you were in the chat. It shows the cards that this message brings to the AI, and the word that called each one.

![The simulator lists the cards that a message triggers, with the words that called them](images/simulator.png)

Under it, the **Checks** tell you what could go wrong: a card without keys, a text that is too long, a word too common to be a key.

## Cards that know each other

Write the name of another card in a text, and Lore Builder links them. Under the text, **Mentions** and **Mentioned by** open the other card in one click. If you rename a card, it offers to correct the old name in the other texts.

## Try things without breaking anything

- **Drafts** are cards that are not ready. The AI never gets them. Drag a card there, or use its **+**.
- The **Enabled** switch turns a card off without moving it, and everything inside it too.
- Removed cards go to the **Trash can**, at the bottom left, where you can restore them.
- **Back up world**, in the menu under the name of the world, at the top left, copies everything. **Restore backup…** goes back to a copy. Do it before a big change.

![The menu of the world, at the top left](images/menu.png)

Backups are on the same disk as your world. To be safe, copy the folder of the world elsewhere from time to time.
