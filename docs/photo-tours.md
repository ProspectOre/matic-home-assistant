# Photo trips

[Saved trips](photo-routes.md) · [Actions](actions.md#photo-trips) · [Privacy](privacy.md) · [Automation blueprints](automation.md)

`matic_robot.run_photo_tour` visits stops in order and returns up to 12 photos.

- `room: Kitchen` lets Matic choose where to stop and face.
- For one trip, an admin can send one robot a room ID and `pose` with `x` and `y` in metres, `heading` in radians and the current `map_session_key`.
- `viewpoint: Front door` uses a saved spot: a position and a direction. For either precise option, `look_around` takes 2 to 4 photos evenly spaced around a full turn.

Saved spots worked on a real robot, which faced within 1 degree of the saved direction. `look_around` has run on the simulated robot only.
In **Photos**, tap the map to [send the robot to a spot](photo-routes.md#choose-spots-on-the-map),
or choose **Take photo now** where the robot stands.
If you switch tabs while choosing spots, choose **Choose a spot** to pick them up on the same
robot and map. Going back keeps them too, until you leave Photos. The AI task, question and consent are not kept.
**Run again** opens the last successful trip for review. On a phone held sideways where the panel is still a sheet, **Browse** jumps to the gallery filters.
Review **Photo privacy** for exclusions, permission and the time between trips. Under **More options**, **Ask AI about each photo** takes a task
and asks you to confirm sharing for this trip. Answers appear only while Photos stays open. **Take photo** says why it is off.
While a trip runs, Photos lists its spots and puts each photo in its spot as it arrives.
**Stop trip** stays on screen; leaving Photos does not stop the robot. A finished trip shows each
photo with its AI answer and any spot it missed, then becomes one album named after the saved trip. **Compare** in
a photo offers earlier ones from the same spot. A refused trip keeps its spots and says what to do next.

Open a photo and choose **Ask AI**. This appears when an available Home Assistant AI task supports images.
Review the task before choosing **Send photo and question**. Its provider may use the cloud.

## Saved spots

`matic_robot.save_photo_viewpoint` saves a named spot. Without coordinates it
saves where the robot stands and the way it faces, so drive it there in the
Matic app first. With `x`, `y` (metres on the map) and `heading` (degrees
counter-clockwise from the map's x axis) it saves that spot instead. A
spot has to be inside a room, at least 25 cm from a no-go zone or stairs,
and not in a no-photo room. `matic_robot.delete_photo_viewpoint` removes one by name or ID.
Both are for administrators only. Spots are kept in Home Assistant's
private storage and erased when the robot is removed.

The robot has reached a spot once it parks within 40 cm of it,
facing within 20 degrees of the heading, in the spot's room. A robot that
reports no heading, as on the dock, is taken to face the right way. It waits two
seconds before the photo so it is not blurred. A spot saved on another
floor is refused until the robot is on that floor.

## Set up privacy and safety

Open **Photo privacy** in Matic Map's **Robot settings** or on **Photos**, or choose **Photo privacy** in the integration's settings.
Trips are disabled until **Allow photo trips** is enabled.
This applies to every trip, including one from an automation or assistant.
The manual **Take photo** button does not enable trips.

Choose the rooms where Home Assistant must not take photos. The restriction
applies to trips, saved spots and manual snapshots. With no-photo rooms
configured, an unknown room or an unavailable map stops a snapshot; a room
removed by remapping must be reviewed in settings before photo commands resume.
The check is on the room the robot stands in, not what the camera sees: a photo
from a permitted room can show a no-photo room through an open doorway, so aim
spots away from one. A stop with `look_around` above 1 faces every
direction, so do not use it beside a doorway into a no-photo room. These settings do not control photos requested in the Matic app.

The minimum time between trips defaults to 15 minutes; `skip_cooldown: true`
starts one anyway, for a trip a person asked for. Only one trip may run per
robot. It requires at least 20% battery, checks again between stops,
and stops after 15 minutes. A cleaning or refill due soon also prevents a trip
from starting. If a refill may be due and its time is unknown, try the trip later. If another clean or navigation takes over, the trip yields.

## Results and notifications

Each photo result includes `photo_id`, `captured_at` and the stop. A room stop
has `room`. A saved spot has `viewpoint`, `room` and `heading` in degrees.

The action checks access to Latest photo when it returns results, including
partial results. Without that access, a person's response omits `url`,
`preview_url`, `map_url` and the AI answer or error. Automations running
without a user can still receive them.

By default, `url` serves a pixelated WebP mosaic of the preview, or of the
full image when there is no preview. Set `full_resolution: true` to request
the full photo. The `preview_url` link always refers to the preview. Use
`map_url` to open the photo in Matic Map. The links in a
`matic_robot_photo_taken` event require a signed-in user who can see Latest photo.

In Matic Map, Photos and Activity show sharp thumbnails from the original photos. Notification previews stay unchanged.

[Missed stops and failures](photo-routes.md#missed-stops-and-failures) says what
comes back when a trip can't do everything.

The action signs `url` and `preview_url` for 24 hours so a phone or another
notification target can fetch that image without signing in. Browsers never
cache the images. Home Assistant saves every photo it reads from the robot to
`matic_robot/photos/<entry id>` in its configuration folder, so links survive a
restart. Each trip files its photos in an album of its own; other snaps go
to the Manual album. Photos older than 30 days are removed, and the oldest go
first once the folder passes 500 MB; the robot keeps its own copies. To delete
a photo from the robot and Home Assistant, an administrator opens it in Matic
Map and chooses **Delete photo**. It can't be undone. If a photo can't be written, a
Repair names the folder and the photo is saved on the next read.

```yaml
actions:
  - action: matic_robot.run_photo_tour
    target:
      entity_id: vacuum.matic
    data:
      stops:
        - viewpoint: Front door
        - room: Kitchen
    response_variable: tour
  - condition: template
    value_template: >-
      {{ tour.robots[0].photos | length > 0
         and tour.robots[0].photos[0].url is defined }}
  - action: notify.mobile_app_my_phone
    data:
      message: Front door just now
      data:
        image: "{{ tour.robots[0].photos[0].url }}"
```

## Ask a question about a photo

Pass `question` and `ai_task_entity_id` together to have a Home Assistant AI
Task entity look at each photo. The entity must be able to generate data from
image attachments; the integration never picks an entity or provider for you.
It receives the full photo and your question, and its provider may send them
outside your home. A person can ask only if they can see Latest photo. Each photo then carries `analysis`, with `problem` and
`unclear` (the photo doesn't show enough to tell), each true or false, and a short
`summary`. The answer is returned to the caller only: it is not added to an event,
an entity or the log. If the AI task fails, the photo is still returned, with
`analysis_error` instead, and the trip goes on. The copy handed to the entity is deleted.

The **Matic: Photo trip on alert** blueprint sends the robot to a room or saved spot
when a sensor turns on or an alarm goes off. Tap **Send home** to stop the trip.
Tap the notification or **Open photo** to see the saved image. **Send robot again**
requests another trip, even during the cooldown. The caption shows the capture
time or AI answer. Look-around photos stay together. If the trip fails or stops,
the notification explains why. Previews are pixelated unless you enable
**Send the full photo**. **Time-sensitive notifications** sets time-sensitive
delivery on iPhone and high priority on Android.

Admins using Assist or MCP can request a pixelated preview with `MaticTakePhoto` or ask an AI Task entity a question with `MaticInvestigate`.
Both run a one-spot trip with every safety check above.

## Stops and errors

The trip requests docking when it finishes, or after an error, only while
the robot is still parked where the trip left it. Start, Pause, Stop or Return
to dock on the robot's Home Assistant entity ends a running trip with an error
before it sends the robot anywhere else; photos it already took are kept. It does not send a stop
or dock command to interrupt a task that took over. Reloading or disabling
the integration ends a running trip the same way, and sends the robot
nothing: a robot parked at a stop docks on its own after its ten-minute
countdown, as it does after any Go to room. Docking is a request, not
proof that the robot physically reached the dock.

No photo is returned for an unknown or mismatched room, an old capture, or an
unconfirmed arrival. Arrival has a three-minute limit and a new photo has a
40-second limit within the overall trip deadline. A stop that runs into one is
[missed](photo-routes.md#missed-stops-and-failures) or ends the trip; no photo is mislabelled.
