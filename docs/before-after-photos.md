# Before and after photos

[Cleaning](cleaning.md) · [Photo trips](photo-tours.md) · [Plan actions](plan-actions.md)

Turn on **Before and after photos** in a plan's rules. The robot takes one photo in
each room, cleans, and goes back for the same view once it is on its dock. Open the
clean in **Activity** to see each room's two photos side by side. Open the second one
and choose **Compare** to see them larger.

A plan with one room has been tried on a robot. Several rooms have run on the
simulated robot only.

## Before you turn it on

- Turn on [photo trips](photo-tours.md#set-up-privacy-and-safety) in **Photo privacy**.
  No-photo rooms are left out.
- To choose a room's view, save a [spot](photo-tours.md#saved-spots) in it. The first
  usable spot counts. Without one, the robot picks where to stand.

Each trip covers up to 12 rooms. Custom areas are cleaned but not photographed, and
**Choose rooms** has no photos.

## Before the clean

Matic Map shows **Taking photos** while the robot visits the rooms. This can add
several minutes. **Stop** or another command during the trip cancels the clean.

The robot can still clean if it skips the photos, gets no picture or misses a
stop and comes to rest between rooms.

Matic leaves the robot alone if another task takes over, it returns to the dock
or it parks somewhere unexpected. If the robot is parked and its room is
unknown, Matic can't confirm it stayed in place. Check its location and
current task, then try again when it's docked.

If the clean is refused while the robot is still waiting where it took the last
photo, Matic sends it home.

## After the clean

The robot waits on its dock until it has at least 20% battery, for up to an hour, then
photographs the rooms it finished. A clean that was stopped or failed has no second
photos, and neither has one followed by another run.

Photos are kept and removed like [any others](photo-tours.md#results-and-notifications).
