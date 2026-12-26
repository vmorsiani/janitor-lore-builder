---
title: Put it on JanitorAI, and bring it back
description: Send your lorebook to JanitorAI, or bring an existing one into Lore Builder
---

# Put it on JanitorAI, and bring it back

Lore Builder and JanitorAI do not talk to each other. You carry your lorebook from one to the other with copy and paste, as a block of text called JSON. You never have to read it.

## Bring your lorebook in

You already have a lorebook on JanitorAI:

1. On JanitorAI, open the lorebook and switch to its `<>` view. Select **all** the text and copy it.
2. In Lore Builder, open your world, or create one for it.
3. Click **Import JSON…** at the top right, paste, then click **Import**.

Each card goes to the section of its type: the characters under **Characters**, and so on. Cards without a type arrive in the **inbox**, at the bottom of the tree. Then drag the cards into each other to build your tree.

Nothing is lost on the way. Settings that Lore Builder does not know are kept, and go back to JanitorAI as they were.

## Send it to JanitorAI

1. Save your cards. Then click **Export to** at the top right, **JanitorAI**, and **Copy to clipboard**.
2. On JanitorAI, open the lorebook, switch to its `<>` view, and paste over what is there. Then save.

![The Export to menu, with JanitorAI and SillyTavern](images/export.png)

For a first lorebook, create an empty one on JanitorAI and do the same.

### After you added new cards

JanitorAI gives each new card a number, its id, to recognize it later. Bring these numbers back once: copy the JSON from the `<>` view again, and import it in Lore Builder. If you forget, nothing breaks. Lore Builder reminds you after an export.

## You changed something on both sides

You can also edit your lorebook on JanitorAI. Bring it back with **Import JSON…** as above:

- What changed only on JanitorAI is updated here.
- What changed only here is kept.
- If the same text changed on both sides, you see both versions and choose.

![Both versions of a text side by side, with the differences underlined](images/import.png)

The text you did not keep goes to the trash can. An import never deletes a card: it tells you which ones are no longer on JanitorAI.

> **A good habit:** if you edited on JanitorAI, import before you export. An export replaces everything that is there.
