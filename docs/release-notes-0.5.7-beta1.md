# Matic 0.5.7 beta 1

Some Matic robots add a suffix to the user ID they issue during pairing. In
0.5.6, pasting one of these pairings into **I already have a pairing** showed
“That is not a valid pairing” before Home Assistant could contact the robot.
This beta accepts that ID during import and Bluetooth pairing. Existing
pairings continue to work without pairing again.

Thanks to [simplytoast1](https://github.com/simplytoast1) for reporting the
failure on two robots in [#607](https://github.com/ProspectOre/matic-home-assistant/issues/607)
and contributing the original fix and tests in [#608](https://github.com/ProspectOre/matic-home-assistant/pull/608).

To try the beta, back up Home Assistant, select `v0.5.7-beta1` in HACS, and
restart Home Assistant. If 0.5.6 rejected your pairing, try importing it again.
The remaining check is whether Home Assistant connects to the affected robot
and shows its current state. You can report that result in #607. Keep the
pairing text private.
