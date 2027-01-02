# Plan format

A plan is one JSON document: levels, rooms, openings (doors, windows, open passages), furniture,
lights/devices, ACs/thermostats and scenes. The original base format is house-control's
[floor-plan.md](https://github.com/0xProbabillity/house-control/blob/main/docs/floor-plan.md);
this file documents the fields read by House 3D, including its own extensions. Some upstream-only
extensions (tree/garland lights and top-level `tvs`/`vacuums`) are not read by this fork.
[`web/public/plans/demo.json`](../web/public/plans/demo.json) is a complete example. You rarely
write it by hand: the editor (gear button in the dashboard) edits every field below, and
"Save & apply" stores the plan in Home Assistant through the House 3D integration
(`house3d/plan/save`, persisted in `.storage/house3d.plan`; older installs fall back to the hidden
`house3d-data` dashboard). The stored plan wins over the bundled one.

For AI agents generating a plan from an uploaded floor-plan image or sketch, see
[plan-guide.md](plan-guide.md).

Every item is centred on `pos` (`[x, z]` metres, x east, z south) and faces +z before `rot`
(degrees). `link: { "service": "homeassistant", "id": "<entity_id>" }` ties an item to Home Assistant.

## Base plan structure

| Field | On | Meaning |
|---|---|---|
| `name` | plan | Shown in the panel header (default `"Home"`). |
| `wallHeight` | plan | Height of the outer walls in metres (default `2.6`). |
| `interiorWallHeight` | plan | Drawn height of interior walls in metres (default `1.25`), so they do not hide the rooms. |
| `outdoorTemp` | plan | Outdoor temperature in °C (default `27`), used to estimate the room temperature of an AC that has no sensor. |
| `camera: { azimuth, elevation }` | plan | Default 3D view angle (defaults `34`, `47`). Walls facing the camera are cut away. |
| `levels: [{ id, name, wallHeight? }]` | plan | Storeys of a home on several floors, lowest first. Rooms, furniture and openings set `level`; lamps and ACs use their room's floor. Without it the plan has one floor (`main`). |
| `rooms[]`: `id`, `name`, `rect`, `floor`, `level` | room | `rect` is `[x, z, width, depth]`; `floor` is `oak`, `walnut`, `tile` or `stone`. |
| `openings[]`: `type`, `from`, `to`, `sill`, `head`, `level` | opening | `type` is `door`, `window` or `open`; `from`/`to` must be axis-aligned. Window `sill`/`head` default `0.85`/`2.1` m. |
| `furniture[]`: `type`, `pos`, `rot`, `level` | furniture | Types: `rug`, `sofa`, `armchair`, `coffeeTable`, `tv`, `tvStand`, `sideboard`, `diningSet`, `island`, `kitchen`, `fridge`, `bed`, `nightstand`, `dresser`, `plant`, `vanity`, `bathtub`, `toilet`, `desk`, `wardrobe`, `bookshelf`, `stairs`. Options: `width`, `depth`, `height`, `size`, `color`, `chairs`, `stools`, `upper`, `sink`, `cooktop`. |
| `lights[]`: `id`, `name`, `room`, `type`, `pos`, `y`, `rot`, `length`, `capabilities`, `color`, `link`, `tuya` | light | `capabilities` is any of `brightness`, `temp`, `color`; `length` is used by strips, curtains, TVs and soundbars. `type` values are listed below. |
| `acs[]`: `id`, `name`, `room`, `type`, `wall`, `pos`, `y`, `rot`, `min`, `max`, `link`, `sensor` | ac | `type` defaults to `ac`; `wall` is `north`, `south`, `east` or `west`; `min`/`max` default `16`/`30`; `sensor` is an optional room thermometer (`{ service, id }`). |
| `scenes[]`: `id`, `name`, `icon`, `lights`, `acs` | scene | `lights` and `acs` map device ids (or `"*"` for all ordinary lamps and non-critical ACs) to values to apply; `icon` defaults to `sun`. |

## House 3D additions

| Field | On | Meaning |
|---|---|---|
| `partOf: "<room id>"` | room | Another rectangle of that room (L-shapes); no wall between them. |
| `active: false` | room | Not part of the smart home: dimmed in 3D (furniture still shows), left out of the room filter. |
| `hidden: true` | room | Kept out of the room filter (closets…). |
| `showHuman: false` | room | Presence sensors in this room draw no figure. |
| `outdoor: true` | room | Outdoor zone: excluded from wall generation, indoor weather checks and the "inside home" test. |
| `north` | plan | True north, degrees clockwise from the plan's up. Sunlight follows HA's `sun.sun` (`?sun=az,el` to try a position). |
| `weather` | plan | Optional Home Assistant `weather.*` entity driving outdoor 3D weather effects (clouds, rain, snow, hail, fog, wind, lightning) and sunlight modulation (`?weather=rainy` to try a state). |
| `type` | light | Besides lamps (`ceiling`, `pendant`, `spots`, `floor`, `table`, `strip`): wall plates `switch`, `outlet`; devices `ceilingFan`, `fan`, `floorFan`, `tv`, `soundbar`, `speaker`, `appliance`, `washer`, `dryer`, `fridge`, `bike`, `presence`, `curtain`, `camera`. |
| `type: "car"`, `model`, `scale`, `color` | device | Parked EV with wallbox charging cable animation and lights driven by `plugConnected`, `charging` and `powered` entities. `model` selects the vehicle style: `"su7"` (default), `"li-one"`, `"mpv"`, or `"mini"`. |
| `type: "curtain"`, `length`, `y`, `color`, `sheer`, `travel` | device | A pair of curtains on a rod: off closes them over the opening, on draws them to the sides. Link it to a Home Assistant `cover.*` entity (`open_cover` / `close_cover` / `set_cover_position`, state `open` is on); unlinked it is simulated with a tap or position slider. `length` is the opening width (default 1.6 m), `y` the rod's height, `color` the fabric colour, `travel` the full open/close animation duration in seconds (default 5 s). Set `sheer: true` for a translucent inner-track sheer curtain that pairs cleanly behind a cloth curtain at the same `pos`. |
| `type: "camera"`, `y`, `presence`, `moving`, `distance`, `inBed` | device | A universal smart camera fixture resting on furniture under it unless `ySnap: false`. Link a Home Assistant `camera.*` entity (`link: { service: "homeassistant", id: "camera.…" }`); tapping it (tile or 3D) opens its detail sheet with a live MJPEG view (`/api/camera_proxy_stream` with snapshot fallback), fullscreen toggle, and a power switch (`camera.turn_on` / `camera.turn_off`) when the entity advertises `supported_features & 1` (`ON_OFF`). The WeChat mini program uses WebSocket snapshots (`house3d/camera/snapshot`) instead of MJPEG. Optionally binds the same `presence` / `moving` / `distance` / `inBed` entities as a `presence` sensor to show a glowing figure when someone is detected. |
| `popup` | camera | Optional display duration in seconds, counted from the first frame. Omitted or `<= 0` disables automatic popups. A linked `moving` sensor takes priority over `presence`; only an off-to-on transition triggers. A newer automatic popup replaces the previous one. |
| `count` | `spots` | Number of visible lamp heads (1–8, default 3). They share one light source. |
| `poweredBy: "<item id>"` | device | A dumb device follows that plate's (or smart plug's) on/off; tapping it highlights the plate. |
| `led` | lamp | What a lamp that can't change colour looks like in 3D: Kelvin (default 3000) or `"#rrggbb"`. |
| `hasLight`, `lightString`, `fanString` | ceilingFan | Light kit or not; pull-string states (`"off"`): only what is pulled on runs. |
| `confirm`, `confirmOff`, `critical` | any | Ask before switching (media players ask both ways unless `confirm: false`); `critical` keeps All on/off, scenes and groups away from it (a fridge's plug). |
| `remote`, `volumeScript` | tv | `remote.*` entity for the D-pad (remote.send_command); a script called with `steps: ±1` for volume. |
| `tvColour: {interval, band, light, target, fade}` | tv | The TV sheet's "Backlight from the picture": its `input_number` helpers (sample interval, band), the plan id of the lamp behind it, whose `follow` is the switch, the `input_select` of the light that follows now (the sheet's "Light that follows" swaps it; the follow switch shows on that lamp's sheet), and an `input_number` fade in ms for lamps without a step script that are not KAJPLATS. Without it the sheet uses `input_number.tv_colour_interval` / `tv_colour_band`, `input_select.tv_backlight_target`, `input_select.tv_colour_fade` and the first lamp with `follow`. `tools/tv_setup.py` writes it. |
| `follow` | lamp | An `input_boolean` shown as "follows the picture" in the lamp's sheet (see examples/tv-backlight). |
| `presence`, `moving`, `distance`, `inBed` | presence | Entities of a presence sensor (e.g. an LD2410 radar). A figure stands at the measured distance in the direction the sensor faces, sways while moving, lies on the nearest bed when in bed. |
| `type: "car"`, `plugConnected`, `charging`, `powered`, `color` | device | A read-only SUV. In **Vehicle charging**, select HA `binary_sensor.*` entities for cable connection and charging. Vehicle power also accepts `lock.*`: `unlocked` lights the vehicle, `locked` or unavailable does not. The cable and green current are independent of vehicle power. Body colour and bindings are optional. |
| `scale` | car | Uniform model scale from `0.25` to `2`, default `1`. In the editor, **Model scale, %** sets the same value as a percentage. The car, charger, cable and picking area scale together. |
| `ySnap: false` | small devices | Don't sit on the furniture underneath (presence sensors, TVs, soundbars, speakers, table lamps, appliances, floor fans and cameras do by default). |
| `type: "thermostat"` | ac | A wall screen instead of a split AC. |
| `type: "cabinet"`, `rot` | ac | Floor-standing cylindrical AC, using the same controls and entity bindings as a wall AC. `pos` is the centre of its base; `wall` and `y` are not used. `rot` is the direction the vent faces (default `0°` south; `90°` east). |
| `sink`, `cooktop` | kitchen | Both default to `true` and can be turned off separately in the furniture editor. The hood follows the cooktop and is only drawn when `upper` is enabled. If only one fixture is shown, it is centred along the width of that cabinet segment. |
| `type: "vacuum"`, `vacuumEntity` | device | Fixed dock and read-only `vacuum.*` entity. Set `pos` to the centre of the robot when docked, in the room on the intended floor. `rot` is the model's facing; it does not rotate the reported position. |
| `xAttribute`, `yAttribute`, `coordinateScale`, `coordinateRotation`, `invertY` | vacuum | Names of the two relative coordinate attributes. A literal key takes precedence over a dotted path. Multiply both coordinates by `coordinateScale` (positive, default `1`; use `0.001` for mm), optionally invert Y, then rotate in plan axes (`+90` turns south toward east). The resulting offset is added to the dock. |
| `mapAttribute`, `mapId` | vacuum | Optional pair: attribute path and expected map ID (text). A mismatch hides the robot, not the dock. Docked state parks it at the anchor without coordinates. Paused state can retain its last valid point; other missing coordinates and unavailable state hide the robot. |
| `url` | vacuum | Optional web link, HA path, or app deep link (e.g. `mihome://`). Clicking the dock or visible robot asks the browser to open it. App links require a compatible installed app and browser. Leave it blank to disable navigation. |
| `toggle: true` | scene | On/off room button: a tap applies the scene's On values; the next tap, while any of its lamps or ACs is on, turns them off. |

The robot glides between reported positions at up to 0.2 metres per second without predicting a path. It turns toward its displayed movement and realigns with the dock when Home Assistant reports `docked`. Cleaning shows a green pulse around the robot; an offline entity shows a red pulse at the dock, not a guessed robot location. With reduced motion enabled, rings are static and pose changes are immediate.

## Found automatically (nothing to configure)

- **HA groups** (any entity with an `entity_id` member list, nested ones expanded) become group chips and rounded floor zones.
- **Auto-off timers** on a linked device: a plug's own auto-off (TP-Link/Tapo "Auto-off enabled" / "Turn off in" / "Auto-off at"), a countdown number on the same device (Tuya "Timer"), or an automation "turns on → delay → turn off". A draining badge shows in 3D and a countdown in the device's sheet.

`tools/check_plan.py <plan.json>` checks a plan for furniture through walls, overlaps, blocked doors,
seating that doesn't face the room, wall plates hidden behind furniture and more.
