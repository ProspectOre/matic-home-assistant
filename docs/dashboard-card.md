# Dashboard card

[Matic Map](map.md) · [Entities](entities.md) · [Privacy](privacy.md#map-access)

The **Matic Map** card puts the live map and the everyday controls on a Home
Assistant dashboard. It comes with the integration, so there is nothing else to
install.

## Add it

1. Open a dashboard and choose **Edit**, then **Add card**.
2. Search for **Matic Map** and choose it.
3. Check the robot, then choose **Save**.

If the card isn't listed right after an update, reload the page.

## What it shows

- **The live map** with room names and the robot's position. A tap opens Matic
  Map on that robot. Dragging on it scrolls the dashboard.
- **The robot's status**, with **Pause**, **Resume**, **Stop** or
  **Send to dock** when one applies.
- **Clean everything** and a **Run** button for each enabled plan. During a clean the map expands to fill their space.

With more than one robot, the card also shows its robot's name. Add one card for
each robot.

Everyone who can open the dashboard sees the card. Its buttons call Home
Assistant actions, so Home Assistant's permissions apply. The map follows the
permission of the robot's `Map` camera; [Privacy](privacy.md#map-access) says
how to close it. The card then keeps its buttons.

## Settings

| Setting | In YAML | What it does |
| --- | --- | --- |
| Robot | `entity` | The robot's vacuum entity. Without one the card uses your first robot. |
| Show the map | `show_map` | Turn it off for a small card with only the controls. |
| Show Clean everything | `show_clean_everything` | Hide the whole-floor start button on a shared dashboard. |
| Show saved plans | `show_plans` | Show or hide the plan buttons. |
| Plans to show | `plans` | Plan names, in the order to show them. Leave it empty for every enabled plan. With several robots the editor lists all their plans, and the card shows only its own robot's. If you rename a plan, choose it again here. |

The three switches are on unless you turn them off.

```yaml
type: custom:matic-map-card
entity: vacuum.matic
plans:
  - Weekday
  - Kitchen after dinner
```

In a sections view, set the card's size in the editor's **Layout** tab.
