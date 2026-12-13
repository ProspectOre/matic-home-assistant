# Matic 0.5.7

Some newer Matic robots add a suffix to the user ID they issue during pairing.
Home Assistant now accepts these IDs when you import a pairing or pair over
Bluetooth.

If you saw “That is not a valid pairing” in 0.5.6, update Matic in HACS,
restart Home Assistant, and try **I already have a pairing** again with the
same pairing text. Keep that text private. If your robot is already connected,
you don’t need to pair it again.

Thanks to [simplytoast1](https://github.com/simplytoast1) for reporting the
problem on two robots in [#607](https://github.com/ProspectOre/matic-home-assistant/issues/607)
and contributing the original fix and tests in [#608](https://github.com/ProspectOre/matic-home-assistant/pull/608).
Thanks to [ajml45](https://github.com/ProspectOre/matic-home-assistant/issues/607#issuecomment-7382041806)
for confirming the beta worked on firmware v186.12.
