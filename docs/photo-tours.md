# Photo checks

[Routes](photo-routes.md) · [Actions](actions.md#photo-checks) · [Privacy](privacy.md) · [Automation blueprints](automation.md)

`matic_robot.run_photo_tour` visits stops in order and returns up to 12 photos.

- `room: Kitchen` lets Matic choose where to stop and face.
- For one check, an admin can send one robot a room ID and `pose` with `x` and `y` in metres, `heading` in radians and the current `map_session_key`.
- `viewpoint: Front door` uses a saved position and direction. For either precise option, `look_around` takes 2 to 4 photos evenly spaced around a full turn.

Precise stops have been tested in simulation. Testing on a robot is still pending.
In **Photos**, choose **Take photo** where the robot stands or open **Photo check** and tap rooms on the plan in visit order.
Each tap adds a numbered stop to the list below the plan; drag to reorder. **Add a stop** adds a viewpoint or a repeat visit. Tap a stop and choose **Set position**. Drag the camera to move it or use arrow keys for 5 cm steps.
Aim with the dot or angle slider. The cone indicates direction only. Walls and the camera’s field of view affect the photo.
Choose **Done** for this check or **Save as viewpoint** to reuse the position. **Save check** keeps a named route in this browser for your account, robot and map. **Run again** opens the last successful check for review.
Both keep positions and angles without AI questions or consent. Check the route and choose **Start check** to send it. If you switch tabs while drafting a check, reopen **Photo check** to pick up the stops on the same connected robot and map. The draft does not keep the AI task, question or consent. **Cancel** clears the draft; **Save check** keeps it for later. On a phone held sideways where the panel is still a sheet, **Browse** jumps to the gallery filters.
Review **Photo privacy** for exclusions, check permission and cooldown. Under **Ask AI about each photo**, choose a task
and confirm sharing for this check. Answers appear only while Photos stays open. **Start check** says why it is off.
While a check you started runs, Photos marks each stop saved, now, waiting or missed and shows its photos as they arrive.
**Stop check** stays on screen; leaving Photos does not stop the robot. A finished check reports its photo count and
AI answers, and becomes one album captioned by room and time. A refused check keeps its route and says what to do next.

Open a photo and choose **Ask AI**. This appears when an available Home Assistant AI task supports images.
Review the task before choosing **Send photo and question**. Its provider may use the cloud.

## Viewpoints

`matic_robot.save_photo_viewpoint` saves a named spot. Without coordinates it
saves where the robot stands and the way it faces, so drive it there in the
Matic app first. With `x`, `y` (metres on the map) and `heading` (degrees
counter-clockwise from the map's x axis) it saves that spot instead. A
viewpoint has to be inside a room, at least 25 cm from a no-go zone or stairs,
and not in a no-photo room. `matic_robot.delete_photo_viewpoint` removes one by name or ID.
Both are for administrators only. Viewpoints are kept in Home Assistant's
private storage and erased when the robot is removed.

The robot has reached a viewpoint once it parks within 40 cm of the spot,
facing within 20 degrees of the heading, in the viewpoint's room. A robot that
reports no heading, as on the dock, is taken to face the right way. It waits two
seconds before the photo so it is not blurred. A viewpoint saved on another
floor is refused until the robot is on that floor.

## Set up privacy and safety

Open the integration's settings and choose **Photo privacy and safety**.
Checks are disabled until **Allow unattended photo checks** is enabled.
This applies to every check, including one from an automation or assistant.
The manual **Take photo** button does not enable checks.

Choose the rooms where Home Assistant must not take photos. The restriction
applies to checks, viewpoints and manual snapshots. With no-photo rooms
configured, an unknown room or an unavailable map stops a snapshot; a room
removed by remapping must be reviewed in settings before photo commands resume.
The check is on the room the robot stands in, not what the camera sees: a photo
from a permitted room can show a no-photo room through an open doorway, so aim
viewpoints away from one. A stop with `look_around` above 1 faces every
direction, so do not use it beside a doorway into a no-photo room. These settings do not control photos requested in the Matic app.

The minimum time between checks defaults to 15 minutes; `skip_cooldown: true`
starts one anyway, for a check a person asked for. Only one check may run per
robot. It requires at least 20% battery, checks again between stops,
and stops after 15 minutes. A robot schedule due soon also prevents a check
from starting. If another clean or navigation takes over, the check yields.

## Results and notifications

Each result names its stop: `room` for a room stop, or `viewpoint`, `room` and
`heading` (degrees) for a viewpoint. It also has `photo_id`, `captured_at`,
`url` and `preview_url`. The default `url` serves a pixelated WebP mosaic of
the robot's preview, or of the full image when there is no preview. Set
`full_resolution: true` only when a full photo is wanted; `preview_url` always
refers to the preview. `map_url` opens the photo in Matic Map's Photos, for
a notification to open on a tap. Each photo also fires `matic_robot_photo_taken` with the
same fields, with links that need a signed-in user.

In Matic Map, Photos and Activity show sharp thumbnails from the original photos. Notification previews stay unchanged.

[Missed stops and failures](photo-routes.md#missed-stops-and-failures) says what
comes back when a check can't do everything.

The action's links are signed: each opens that one photo, without signing in,
for 24 hours, so a phone or other notify target can fetch it. Browsers never
cache them.
Home Assistant saves every photo it reads from the robot to
`matic_robot/photos/<entry id>` in its configuration folder, so links survive a
restart. Each check files its photos in an album of its own; other snaps go
to the Manual album. Photos older than 30 days are removed, and the oldest go
first once the folder passes 500 MB. Home Assistant does not delete images
from the robot; manage those in the Matic app. If a photo can't be written, a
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
outside your home. Each photo then carries `analysis`, with `problem` (true or
false) and a short `summary`. The answer is returned to the caller only: it is
not added to an event, an entity or the log. If the AI task fails, the photo
is still returned, with `analysis_error` instead, and the check goes on. The copy handed to the
entity is deleted when the answer arrives.

The **Matic: Photo check on alert** blueprint sends the robot to a room or viewpoint
when a sensor turns on or an alarm goes off. Tap **Send home** to stop the trip.
Tap the notification or **Open photo** to see the saved image. **Send robot again**
requests another trip, even during the cooldown. The caption shows the capture
time or AI answer. Look-around photos stay together. If the check fails or stops,
the notification explains why. Previews are pixelated unless you enable
**Send the full photo**. **Time-sensitive notifications** sets time-sensitive
delivery on iPhone and high priority on Android.

Admins using Assist or MCP can request a pixelated preview with `MaticTakePhoto` or ask an AI Task entity a question with `MaticInvestigate`.
Both run a one-stop check with every check above.

## Stops and errors

The check requests docking when it finishes, or after an error, only while
the robot is still parked where the check left it. Start, Pause, Stop or Return
to dock on the robot's Home Assistant entity ends a running check with an error
before it sends the robot anywhere else; photos it already took are kept. It does not send a stop
or dock command to interrupt a task that took over. Reloading or disabling
the integration ends a running check the same way, and sends the robot
nothing: a robot parked at a stop docks on its own after its ten-minute
countdown, as it does after any Go to room. Docking is a request, not
proof that the robot physically reached the dock.

No photo is returned for an unknown or mismatched room, an old capture, or an
unconfirmed arrival. Arrival has a three-minute limit and a new photo has a
40-second limit within the overall check deadline. A stop that runs into one is
[missed](photo-routes.md#missed-stops-and-failures) or ends the check, instead
of getting an incorrect label.
