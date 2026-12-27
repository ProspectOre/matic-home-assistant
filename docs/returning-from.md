# Why the robot is returning

[Automations](automation.md) · [Robot command actions](robot-command-actions.md)

The vacuum shows returning on every drive home. Its `returning_from` attribute
says what the robot comes home from, whether Home Assistant, the Matic app or a
schedule sent it out:

| `returning_from` | The robot |
| --- | --- |
| `clean` | was cleaning. A water refill during the clean doesn't change that |
| `sink` | was at the sink for a water refill, without a clean |
| `visit` | was sent to a room or a spot, or took photos |

It is empty when the robot isn't on its way home, and when Home Assistant didn't
see what the robot did before, such as after a restart. If the Matic app sends the
robot from the sink straight to a room, that drive says `sink` too. It can follow the
returning state by a few seconds, so trigger on the attribute:

```yaml
triggers:
  - trigger: state
    entity_id: vacuum.matic
    attribute: returning_from
    to: clean
```

`clean` doesn't say that the clean is done: the robot also drives home after a
Stop, or to recharge and carry on. To act on the result, use
[Cleaning finished](automation-events.md) and its `completed` field.
