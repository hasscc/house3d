# 🏠 3D智家 (House 3D)

![夜间 3D 家庭环绕视图：灯光与阴影实时渲染](docs/media/hero-orbit-night.gif)

**3D智家（House 3D）** 是一个运行在 Home Assistant 中的实时 3D 智能家居控制面板与自定义集成。在 3D 模型中轻点灯光即可开关，长按调节亮度、色温与色彩；灯光、插座、风扇、空调、电视、扫地机与人体存在传感器的状态都会实时同步呈现。内置中文户型编辑器，支持多楼层、多户型独立侧边栏入口，并可选配端到端加密（E2EE）的微信小程序远程访问。

基于 [ha-house3d](https://github.com/kichappa/ha-house3d) 与 [house-control](https://github.com/0xProbabillity/house-control)（MIT）构建与增强。

---

<a name="install"></a>
## 安装/更新

> **系统要求**：Home Assistant **2026.12.2** 或更高版本。

#### 方法1: [HACS](https://my.home-assistant.io/redirect/hacs_repository/?category=integration&owner=hasscc&repository=house3d)（推荐）

点击上方链接在 HACS 中添加仓库并下载安装，重启 Home Assistant 后，前往 **设置 → 设备与服务 → 添加集成**，搜索 **3D智家** 即可完成安装。

#### 方法2: 通过 Samba / SFTP 手动安装
> 前往 [Releases](https://github.com/hasscc/house3d/releases/latest) 下载最新的 `house3d.zip`（包含预构建的前端静态文件），解压并将全部内容复制到 HA 配置目录下的 `custom_components/house3d` 文件夹，然后重启 HA。

#### 方法3: 通过 `SSH` 或 `Terminal & SSH` 加载项执行一键安装命令
```shell
wget -O - https://get.hacs.vip | DOMAIN=house3d REPO_PATH=hasscc/house3d bash -
```

#### 方法4: `shell_command` 服务
1. 复制代码到 HA 配置文件 `configuration.yaml`
   ```yaml
   shell_command:
     update_house3d: |-
       wget -O - https://get.hacs.vip | DOMAIN=house3d REPO_PATH=hasscc/house3d bash -
   ```
2. 重启 HA 使配置生效
3. 在开发者工具中执行服务 [`action: shell_command.update_house3d`](https://my.home-assistant.io/redirect/developer_call_service/?service=shell_command.update_house3d)
4. 再次重启 HA 使插件生效

---

## 快速上手

1. **添加集成**：安装并重启 HA 后，在 **设置 → 设备与服务 → 添加集成** 中搜索并添加 **3D智家**。
2. **自动挂载侧边栏**：添加完成后会自动创建默认户型并在侧边栏挂出 **3D智家**（`/house3d`），无需手动复制静态文件或配置仪表盘。
3. **编辑户型与绑定设备**：打开侧边栏 **3D智家**，点击右上角设置按钮进入简体中文户型编辑器，绘制房间、楼层、门窗与家具，为灯具/空调/设备关联真实 HA 实体，点击 **保存并应用** 即可生效。

---

## 用 AI 生成户型

把户型图、手绘草图或现场尺寸草图上传给支持图片的 AI，并附上以下提示词，即可生成可直接导入 **3D智家** 的 JSON 户型：

```text
根据我提供的户型图和以下指南，生成一份可以直接导入3D智家的 json 文件。
https://github.com/hasscc/house3d/raw/refs/heads/main/docs/plan-guide.md
```

生成后，在 **3D智家的 Web 端**（Home Assistant 侧边栏面板）右上角进入编辑器，点击 **导入…** 选择该 JSON，检查无误后点击 **保存并应用**。字段说明见 [docs/plan-format.md](docs/plan-format.md)，面向生成的完整绘制指南见 [docs/plan-guide.md](docs/plan-guide.md)。

---

## 多户型与远程访问

- **多户型独立入口**：在 **3D智家** 集成页面点击 **添加户型**，可新增多个户型子条目，每个户型均可独立配置侧边栏标题、图标、路径与显示开关，互不干扰。
- **微信小程序远程访问（可选）**：
  - 未添加任何微信绑定时，集成完全处于本地模式，不建立任何外部连接；
  - 在集成页面点击 **添加微信绑定**，使用微信小程序扫码即可启用远程访问；
  - 全程强制 **端到端加密（E2EE）**，加密密钥仅保存在你的 Home Assistant 与手机本地，中继服务器无法解密任何设备数据；
  - 在对应微信子条目的 **管理绑定** 菜单中，支持添加同账号其他手机、按绑定勾选可见户型（权限隔离）、升级订阅 / 续费以及重置加密密钥；删除子条目即可立即断开并撤销授权。

<p align="center">
  <img height="320" src="docs/media/weixin-miniprogram.jpg" alt="house3d weixin miniprogram" />
  <img height="320" src="https://github.com/user-attachments/assets/556eecaf-bbae-43bd-acbe-ed172472661c" alt="house3d-integrate" />
</p>
<p align="center">微信扫码打开 <strong>3D智家</strong> 微信小程序。</p>

---

## 致谢

- [ha-house3d](https://github.com/kichappa/ha-house3d) 与 [house-control](https://github.com/0xProbabillity/house-control)（MIT，[web/LICENSE.house-control](web/LICENSE.house-control)）
- [three.js](https://threejs.org)、[Lucide](https://lucide.dev)、[Vite](https://vitejs.dev)、[PyNaCl](https://pynacl.readthedocs.io)、[segno](https://segno.readthedocs.io)

## 开源协议

[MIT](LICENSE)
