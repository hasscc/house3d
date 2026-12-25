# 3D智家户型绘制指南

本指南用于：用户上传**户型图、手绘草图或现场尺寸草图**时，AI Agent 根据图片信息生成一份可直接导入 3D智家 的 `plan.json`。

配套字段参考：[plan-format.md](plan-format.md)。完整示例：[`web/public/plans/demo.json`](../web/public/plans/demo.json)。

## 1. 输出要求

- 输出一个合法的 JSON 对象：JSON 本身不要注释、不要尾逗号、不要额外说明字段；比例估算或未确定项可以放在 JSON 代码块之后的 1–3 句文字里
- 字段名严格使用英文、区分大小写；字符串使用 UTF-8（中文房间名可以直接保留）
- 不要编造 Home Assistant 实体 ID：用户没有提供实体时，省略 `link` / `sensor` / `tuya`，所有设备按模拟设备处理；如果用户提供了 HA 地址和令牌或 SSH 访问方式，可以主动提示自动读取并绑定真实实体 ID（见第 7 节）
- 不要输出未知字段；拿不准的尺寸、比例和假设，在 JSON 之外的回复里简短说明
- 输出前必须自检：
  1. 所有 `type` 都在白名单内
  2. 所有 `id` 唯一
  3. 所有 `room` 引用存在的房间
  4. 所有门窗端点落在房间边线上且水平或垂直
  5. 所有家具/设备都在房间内、不压墙、不重叠
  6. `normalize(plan, { strict: true })` 不报错
  7. 如环境里有仓库工具，执行 `python3 tools/check_plan.py <plan.json>` 应为 0 违规（该脚本目前只检查单层户型；多层户型会提示 `[-] several floors`，应拆成单层分别检查）

部署/导入方法见第 13 节。

## 2. 坐标系与单位

- 单位：米（m）
- 俯视图：`x` 向右（东），`z` 向下（南），原点 `(0, 0)` 放在整套户型左上角
- 房间用轴对齐矩形：`rect: [x, z, width, depth]`
  - `x, z` 是矩形左上角（西北角）
  - `width` 沿 x 方向，`depth` 沿 z 方向
- 所有物体中心点用 `pos: [x, z]`
- 角度用度（°）：`0` 朝 +z（下/南），`90` 朝 +x（右/东），`180` 朝 -z（上/北），`-90`/`270` 朝 -x（左/西）
- 家具和设备默认正面朝 +z（南），`rot` 控制朝向；不写 `rot` 时按 `0` 处理
- 精度建议：坐标保留 2 位小数，尽量吸附到 0.05 或 0.10 m 的网格

## 3. 从图片得到尺寸

1. 先识别外墙轮廓和所有房间分隔
2. 找一个可靠参照估算比例：
   - 门宽约 `0.80–0.90 m`
   - 双人床宽 `1.50` 或 `1.80 m`，长 `2.00 m`
   - 厨房台面深约 `0.60 m`
   - 马桶约 `0.40 × 0.66 m`
   - 常见层高/墙高 `2.6–2.8 m`
3. 如果图上有标注尺寸，以标注为准；没有标注时选一个参照物确定比例后统一换算，并在 JSON 外说明“按门宽 0.85 m 估算”
4. 不要用夸张尺寸：普通住宅房间边长通常在 `2–8 m`，整套户型不要超过 `30 m`
5. 图是斜拍/透视照片时，尽量先按正交俯视近似；不能确定的尺寸取合理值

## 4. 画房间与外墙

### 4.1 基本规则

- 房间只能由轴对齐矩形组成，每个房间：
  ```json
  { "id": "living", "name": "客厅", "rect": [0, 3.6, 6.4, 4.6], "floor": "oak" }
  ```
- `floor` 可选：`oak`（木地板，默认）、`walnut`（深色木）、`tile`（瓷砖）、`stone`（石材）
- `id` 建议用英文小写 + 点/下划线，房间用 `living`、`master`，设备用 `living.ceiling` 这类前缀
- 相邻房间共享同一条边时，边会自动生成内墙；不要为墙体留空隙或重叠房间
- 房间不能重叠；房间边线要对齐（例如 `x: 0 → 6.4` 和另一间 `x: 6.4 → 10.4`）
- 如果图片上有斜墙或弧形墙：用 2–4 个轴对齐矩形近似，优先保证房间连通和主要开口位置
- 默认墙高 `wallHeight: 2.6`，内墙绘制高度 `interiorWallHeight: 1.25`，可放在 plan 顶层

### 4.2 L 型、U 型、凸型房间

**不要**尝试用单个多边形。用一个主矩形 + 若干 `partOf` 矩形拼：

```json
"rooms": [
  { "id": "living", "name": "客厅", "rect": [0, 0, 4, 4], "floor": "oak" },
  { "id": "living.arm", "partOf": "living", "rect": [0, 4, 2, 2] }
]
```

- `partOf` 必须指向主房间（不带 `partOf` 的那个）
- 不能嵌套 `partOf`
- 同一主房间的矩形贴边处不会生成墙
- `partOf` 矩形的名称、地板、楼层、`active`、`hidden`、`showHuman`、`outdoor` 跟随主房间，不要单独设置
- 放在 `partOf` 矩形里的灯/空调，`room` 仍建议写主房间 `id`
- 拼块要恰好贴边，不留缝、不重叠

### 4.3 房间可选属性

- `active: false`：储物间/不参与智能家居的房间（3D 里变暗，但仍显示家具）
- `hidden: true`：不出现在房间筛选里（衣柜间等）
- `showHuman: false`：该房间不显示人体模型
- `outdoor: true`：室外区域（阳台/露台等，不生成墙，不参与室内天气判定）

## 5. 门窗与通道

所有门窗都是房间边线上的轴对齐线段：

```json
"openings": [
  { "type": "door",   "from": [2.0, 3.6], "to": [2.85, 3.6] },
  { "type": "window", "from": [0, 1.0],   "to": [0, 2.6], "sill": 0.85, "head": 2.1 },
  { "type": "open",   "from": [6.4, 4.5], "to": [7.2, 4.5] }
]
```

- `type`：`door`（门）、`window`（窗）、`open`（无门通道/缺口）
- `from`/`to` 必须同 x（竖墙）或同 z（横墙），并且正好落在某段房间边线上
- 门宽一般 `0.75–0.95 m`；`open` 通道一般 `0.9–1.5 m`
- 窗宽一般 `1.2–2.0 m`，`sill` 默认 `0.85`，`head` 默认 `2.1`；窗只能放在外墙
- 内墙连接两个房间时，需要放 `door` 或 `open`，否则两个房间不连通
- 整套户型至少有一个对外门（外墙上的 `door` 或 `open`）
- 同一房间的 `partOf` 块贴边处天然无墙，不需要再放门
- 检查：每个房间必须能通过门/通道到达；门洞两侧 0.7 m 内不要放家具

## 6. 家具

家具是纯装饰，居中放在 `pos`，默认朝 +z，`rot` 决定朝向。

```json
"furniture": [
  { "type": "sofa", "pos": [3.6, 5.7], "rot": -90, "width": 2.4, "color": "#8b93a7" },
  { "type": "rug", "pos": [2.4, 5.7], "size": [2.8, 3.0] },
  { "type": "coffeeTable", "pos": [2.2, 5.7], "rot": 90 }
]
```

可用 `type`：

`rug`、`sofa`、`armchair`、`coffeeTable`、`tv`、`tvStand`、`sideboard`、`diningSet`、`island`、`kitchen`、`fridge`、`bed`、`nightstand`、`dresser`、`plant`、`vanity`、`bathtub`、`toilet`、`desk`、`wardrobe`、`bookshelf`、`stairs`

常用可选字段：

- `width`：宽度；`depth`：楼梯长度；`height`：书架/植物/衣柜/楼梯高度
- `size`：地毯尺寸 `[width, depth]`
- `color`：家具颜色（十六进制）
- `chairs`：餐桌椅数量（默认 6）
- `stools`：岛台凳数量（默认 3）
- `upper`、`sink`、`cooktop`：厨房吊柜/水槽/灶台（默认 `true`）

布局规则（`tools/check_plan.py` 会检查）：

- 家具必须完全在所属房间内，距墙面内侧至少 `0.06 m`
  - 外墙厚 `0.20 m`（半墙 `0.10 m`），内墙厚 `0.10 m`（半墙 `0.05 m`）
- 家具之间不能重叠；例外：地毯可以压在允许的家具下方（沙发、扶手椅、茶几、餐桌、书桌、床、床头柜、岛台）
- 靠墙家具（`tv`、`tvStand`、`dresser`、`wardrobe`、`kitchen`、`bookshelf`、`sideboard`、`vanity`、`toilet`）必须正放（`rot` 是 90° 的倍数）、背面贴墙、不能穿墙，也不能挡在门洞/通道前
- 沙发、扶手椅正面要朝向同房间的电视或茶几（夹角 30° 内）
- 床头（`bed` 的 -z 侧）靠墙，距离墙面不超过 `0.15 m`，床头后不能是门/通道
- 书桌（`desk`）的背面也要朝向最近的墙（`rot` 是 90° 的倍数）
- 门洞两侧 `0.7 m` 内只允许放地毯；宽 `> 1.2 m` 的 `open` 通道至少保留 `0.9 m` 宽通道
- 高家具不要挡在窗前
- 家具放不下时优先减少数量或缩小 `width`，不要压墙或互相穿插

## 7. 灯光与设备

灯/设备放在 `lights` 数组：

```json
"lights": [
  {
    "id": "living.ceiling", "name": "吸顶灯", "room": "living",
    "type": "ceiling", "pos": [2.6, 5.7],
    "capabilities": ["brightness", "temp"]
  },
  {
    "id": "living.floor_lamp", "name": "落地灯", "room": "living",
    "type": "floor", "pos": [0.4, 4.0],
    "capabilities": ["brightness", "temp"]
  }
]
```

可用 `type`：

- 灯具：`ceiling`、`pendant`、`spots`、`floor`、`table`、`strip`
- 墙上面板/插座：`switch`、`outlet`（需要贴墙放置）
- 设备：`ceilingFan`、`fan`、`floorFan`、`tv`、`soundbar`、`speaker`、`appliance`、`washer`、`dryer`、`fridge`、`bike`、`presence`、`curtain`、`camera`、`car`、`vacuum`

常用规则：

- `ceiling`：放在房间中心附近，`y` 可省略（默认接近天花板）
- `strip`：可设置 `length`（长度）、`rot`、`y`
- `spots`：可设置 `count`（灯头数量，1–8）
- `switch` / `outlet`：`pos` 放在房间墙线上，默认高度分别为 `1.2` / `0.3 m`；不要被高家具挡住
- `table` / `tv` / `soundbar` / `speaker` / `presence` / `appliance` / `floorFan` / `camera`：放在家具上方时会自动吸附到家具顶面（`ySnap` 默认开启，设为 `false` 可关闭）；`tv`/`soundbar` 可设置 `length`
- `tv` 或链接到 `media_player.*` 的媒体设备可以设置 `remote`、`volumeScript`，不要凭空编造
- 无实体时不要写 `link`；有用户明确给出实体时使用：
  ```json
  "link": { "service": "homeassistant", "id": "light.living_ceiling" }
  ```
- 一个没有自己芯片的设备（普通灯、电视等）可以用 `poweredBy` 指向同计划的 `switch`/`outlet` 的 `id`
- 开关确认：仅电视/音箱等媒体设备默认开启二次确认（可用 `confirm: false` 取消）；普通灯/插座默认不确认，需要时可设 `confirm: true` 或仅关机确认 `confirmOff: true`；`critical: true` 可防止全屋开关/场景误关（如冰箱插座）
- 灯具没有 `capabilities` 时默认只有开关；可填 `brightness`、`temp`、`color`
- 没有指定亮度/颜色能力时不要随意写 `capabilities`

### 特殊设备简表

- **窗帘** `type: "curtain"`：放在窗附近，`length` 默认 1.6，`y` 默认杆高，`travel` 默认 5 秒，`sheer: true` 表示纱帘；可绑定 `cover.*`
- **摄像头** `type: "camera"`：默认吸附在家具上，`ySnap: false` 可关闭；绑定 HA 的 `camera.*` 实体；可选绑定 `presence` / `moving` / `distance` / `inBed`
  - 推荐接入方式：先用 **go2rtc** 把摄像头（小米/RTSP/ONVIF 等）转成 MJPEG，再通过 HA 的 **MJPEG IP Camera** 集成接入，生成 `camera.*` 实体后在 plan 里绑定即可
  - 绑定后 Web 面板走 MJPEG 实时画面（`/api/camera_proxy_stream`）并支持快照兜底；小程序端通过 `house3d/camera/snapshot` 拉取快照
- **存在传感器** `type: "presence"`：可绑定 `presence` / `moving` / `distance` / `inBed` 实体，用于 3D 人体
- **扫地机** `type: "vacuum"`：固定在底座的只读设备，`vacuumEntity` 绑定 `vacuum.*` 实体，`pos` 放在机器人回充停靠时的中心位置，`rot` 是机器人朝向（不会旋转上报的位置）。定位配置：
  - `xAttribute` / `yAttribute`：填实体属性里相对坐标的键名（如 `map_data.x_to_dock`、`map_data.y_to_dock`）；字面量键优先于点号路径
  - `coordinateScale`：坐标单位换算，默认 `1`；属性单位是毫米时填 `0.001`
  - `coordinateRotation`：按户型坐标系旋转相对坐标（度数，`+90` 会把朝南转为朝东）
  - `invertY`：需要反向 Y 轴时填 `true`
  - `mapAttribute` + `mapId`（必须同时填）：多地图时用来匹配地图；地图 ID 不匹配时只隐藏机器人，底座仍显示
  - `url`：可选；点击底座/机器人打开的 HA 或 App 链接
  - 机器人停靠时直接停在 `pos`；暂停时保留最后一个有效位置；坐标缺失或实体不可用时隐藏机器人
- **车辆** `type: "car"`：可选 `model`（`su7` / `li-one` / `mpv` / `mini`）、`scale`（0.25–2，默认 1）、`plugConnected`/`charging`/`powered` 实体
- **空调** 放在 `acs` 数组：
  - 壁挂：`{ "id": "living.ac", "room": "living", "wall": "west", "pos": [0, 4.5] }`（`wall` 为 `north`/`south`/`east`/`west`，`pos` 在墙上）
  - 立柜：`type: "cabinet"`，`pos` 是底座中心，`rot` 是出风方向，可不用 `wall`
  - 温控器：`type: "thermostat"`，挂墙（`wall` 为 `north`/`south`/`east`/`west`），`y` 默认 1.5
  - 可选 `min`/`max` 温度范围（默认 16/30）

### 自动读取并绑定 HA 实体（可选）

如果用户提供了 **Home Assistant 地址 + 长期访问令牌**，或者提供了 **SSH** 登录方式，可以主动提示用户：“我可以连接你的 Home Assistant，读取现有实体并把户型里的设备自动绑定到对应实体 ID”，然后按实际查询结果填写绑定字段；最终仍由用户确认。

- **有 HA 地址和令牌**
  - REST：`GET http://<HA地址>:8123/api/states`，请求头 `Authorization: Bearer <令牌>`
  - 或 WebSocket：`ws://<HA地址>:8123/api/websocket` 认证后发送 `get_states`
- **只有 SSH**
  - 登录 HA OS / Supervised 主机或 SSH 加载项后，通常可以直接使用环境变量 `$SUPERVISOR_TOKEN` 调用 Home Assistant API 和 WebSocket（注意不要把令牌打印到日志或写入文件）
  - REST：`curl -H "Authorization: Bearer $SUPERVISOR_TOKEN" http://supervisor/core/api/states`
  - WebSocket：连接 `ws://supervisor/core/websocket`，发送 `{"type":"auth","access_token":"<SUPERVISOR_TOKEN>"}` 认证，再发送 `{"id":1,"type":"get_states"}`
  - 除非用户明确要求，否则不要直接修改或解析 `.storage` 文件
- **匹配与填写**
  1. 按域筛选：`light.*`、`switch.*`、`fan.*`、`climate.*`、`media_player.*`、`cover.*`、`camera.*`、`vacuum.*`、`binary_sensor.*`、`sensor.*`、`weather.*`、`scene.*`，结合 `friendly_name`、区域/设备名和图片里的房间、设备位置判断对应关系
  2. 灯具、设备、媒体设备、窗帘、摄像头：`link: { "service": "homeassistant", "id": "<entity_id>" }`
  3. 空调：`link` 填 `climate.*`；如需室温参考，`sensor` 填 `{ "service": "homeassistant", "id": "sensor.xxx" }`
  4. 人体存在 / 摄像头：`presence`、`moving`、`inBed` 填 `binary_sensor.*`，`distance` 填 `sensor.*`
  5. 扫地机：`vacuumEntity` 填 `vacuum.*`；车辆：`plugConnected`、`charging`、`powered` 填对应 `binary_sensor.*`（`powered` 也支持 `lock.*`）；天气：顶层 `weather` 填 `weather.*`
  6. 无法确定匹配的设备不要猜：保留未绑定，并在 JSON 之外列出候选实体让用户确认
- 只使用实际查询到的实体 ID，仍然禁止编造不存在的实体

## 8. 多层户型

如果图片有多层平面图，每层拆成一个房间组：

```json
"levels": [
  { "id": "ground", "name": "一楼" },
  { "id": "upper",  "name": "二楼", "wallHeight": 2.5 }
]
```

- `rooms`、`furniture`、`openings` 用 `"level"` 指定楼层
- 不写 `level` 默认落在第一层
- 灯和空调属于它们所在房间的楼层，不需要写 `level`
- 楼梯放在下层，`type: "stairs"` 可设置 `depth` / `width`；不写 `height` 时自动升到上一层
- 上下层外墙轮廓尽量对齐；每层都需要有可达的门/通道
- 注意：`tools/check_plan.py` 目前只支持单层，多层户型会直接报 `[-] several floors`；需要逐层拆开校验，或至少用 `normalize(plan, { strict: true })` 验证

## 9. 场景（可选）

如果用户没有要求，可以只保留 1–3 个基础场景；不要引用不存在的设备：

```json
"scenes": [
  {
    "id": "bright", "name": "明亮", "icon": "sun",
    "lights": { "*": { "on": true, "brightness": 1, "temp": 4000 } }
  },
  {
    "id": "cozy", "name": "温馨", "icon": "sofa",
    "lights": { "*": { "on": false }, "living.floor_lamp": { "on": true, "brightness": 0.6, "temp": 2700 } }
  }
]
```

- `icon` 可选：`sun`、`sofa`、`film`、`moon`、`door`、`table`、`bed`、`tv`、`power`、`sparkles`
- 灯键值：`on`、`brightness`（0–1）、`temp`（2200–6500 K）、`color`（`#rrggbb`）
- 空调键值：`on`、`target`、`mode`（`cool`/`heat`/`dry`/`fan`/`auto`）、`fan`（`auto`/`low`/`medium`/`high`/`turbo`）
- `"*"` 只作用于普通灯和普通空调（不含开关面板、无芯片设备，也不含 `critical: true` 的设备）；单个设备条目覆盖 `"*"`
- `toggle: true` 表示上下电场景按钮（第一次开，第二次关）

## 10. 顶层骨架

```json
{
  "name": "我的家",
  "wallHeight": 2.6,
  "interiorWallHeight": 1.25,
  "outdoorTemp": 27,
  "camera": { "azimuth": 34, "elevation": 47 },
  "north": 0,
  "levels": [{ "id": "main", "name": "一楼" }],
  "rooms": [],
  "openings": [],
  "furniture": [],
  "lights": [],
  "acs": [],
  "scenes": []
}
```

- `north`：正北相对图上方向的顺时针角度，不确定时可省略
- `weather`：只有用户明确提供 `weather.*` 实体时才写
- 顶层 `camera` 是默认 3D 视角（方位角/仰角），不是摄像头设备；摄像头设备是 `lights` 里 `type: "camera"`

## 11. 生成流程（Agent 必须按顺序做）

1. **观察图片**：列出所有房间、墙体关系、门窗位置、大型家具、设备符号
2. **定比例**：找参照尺寸，给出整体边界和外墙轮廓
3. **切矩形**：把每个房间拆成轴对齐矩形；L 型用 `partOf`
4. **画门/窗/通道**：检查每个房间是否可达，至少一个对外门
5. **放家具**：先放床/沙发/餐桌/厨房/衣柜等大件，再放地毯/床头柜/植物；确保不压墙、不重叠、朝向正确
6. **放灯/设备/空调**：按房间中心和墙面布置；没有实体信息时省略 `link`；用户提供 HA 地址/令牌或 SSH 时，读取实体列表并自动绑定匹配的实体 ID
7. **补场景**（可选）：只引用存在的灯/空调 id
8. **自检**：检查 id 唯一、引用合法、坐标不越界、所有 type 在白名单、`strict normalize` 通过
9. **输出 JSON**，并在 JSON 外 1–3 句说明比例估算假设和未确定项

## 12. 常见错误

- ❌ 用一个大矩形包住 L 型房间 → 应拆成主矩形 + `partOf`
- ❌ `partOf` 指向另一个 `partOf` 房间 → 应指向主房间
- ❌ 房间互相重叠或留缝 → 边线必须对齐
- ❌ 门/窗端点斜着放或不在墙线上 → 必须同 x 或同 z，并落在房间边线
- ❌ 窗户放在内墙 → 窗只能在外墙
- ❌ 门后放家具挡住门洞 → 门洞两侧 0.7 m 内只放地毯
- ❌ 使用 `type: "wall"`、`type: "room"` 等不存在的类型 → 只使用本指南和 `plan-format.md` 中的类型
- ❌ 编造 `link.id`（如 `light.unknown`）→ 无实体信息就不写 `link`
- ❌ 把 `camera` 顶层视角写成摄像头设备 → 摄像头设备在 `lights` 中 `type: "camera"`
- ❌ 家具超出房间边界或互相重叠 → 缩小尺寸或调整位置

## 13. 如何部署 / 导入 plan

3D智家 的计划最终保存在 Home Assistant 的 `.storage/house3d.plan`（通过集成 WS 命令 `house3d/plan/save`，只有管理员可以保存；旧版本/无集成时会回退到隐藏面板 `house3d-data` 的 `house3d_plan`）。把 Agent 生成的 JSON 导入线上有几种方式：

### 方式 A：通过 3D智家 编辑器（推荐，人工确认）

1. 打开 Home Assistant 侧边栏的 **3D智家** 面板（默认路径 `http://<HA地址>/house3d`；多个计划的面板默认路径为 `/house3d_<plan_id>`，也可以在集成选项里自定义）
2. 点击页面右上角的设置图标，进入编辑界面（`?mode=editor`）
3. 点击顶部 **导入…**（英文界面为 **Import…**），选择 Agent 生成的 `plan.json`
   - 编辑器会用 `normalize(..., { strict: true })` 校验；有错会提示具体原因
   - 导入后不会立刻覆盖线上，先预览检查
4. 检查房间、门窗、家具布局，确认后点击 **保存并应用**（英文界面为 **Save & apply**）
   - 保存到 HA 的 3D智家 计划存储，并立即在 3D 面板生效
   - 如果要覆盖已有计划，当前保存会覆盖当前 `plan_id`（默认 `default`），旧版本会保留在存储的 `prev` 中

### 方式 B：通过 WebSocket 直接保存（适合自动化/脚本）

需要一个有管理员权限的 Home Assistant 长期访问令牌（个人资料 → 安全 → 长期访问令牌），连接 `ws://<HA地址>:8123/api/websocket`，认证后发送：

```json
{
  "id": 1,
  "type": "house3d/plan/save",
  "plan": { ...Agent 生成的完整 plan 对象... },
  "plan_id": "default"
}
```

成功后返回 `{"id":1,"success":true,"result":{"plan_id":"default","version":"...","saved":"..."}}`。

- `plan_id` 省略时默认 `default`
- 必须是管理员账号的 token，否则会返回 `unauthorized`
- 发送前先用 `normalize(plan, { strict: true })` 或 `python3 tools/check_plan.py` 本地校验
- 不要直接手工改 `.storage/house3d.plan`，避免 HA 覆盖或损坏存储；用上面的 WS 接口或编辑器导入

### 方式 C：通过面板/文件的注意点

- 不要把私有 `plan.json` 提交进仓库；`web/public/plans/` 只放演示计划，线上的计划通过 HA 存储保存
- 多户型（`plan_id` 不是 `default`）保存时必须显式传 `plan_id`，否则会写到默认户型
- 保存后如果页面仍显示旧画面，刷新 `/house3d` 页面即可（前端会重新读取 `house3d/plan/get`）
